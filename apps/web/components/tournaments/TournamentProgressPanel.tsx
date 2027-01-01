'use client';

import { Activity, ListChecks, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import useSWR from 'swr';

import { Button } from '@/components/kit/controls/Button';
import { IconButton } from '@/components/kit/controls/IconButton';
import { Timestamp } from '@/components/kit/format/Timestamp';
import { Panel, PanelBody } from '@/components/kit/layout/Panel';
import { RowList, RowListItem } from '@/components/kit/layout/RowList';
import { SectionHeader } from '@/components/kit/layout/SectionHeader';
import { JobStateBadge } from '@/components/kit/status/JobStateBadge';
import { EntityLink } from '@/components/kit/tables/EntityLink';
import { Progress } from '@/components/ui/progress';
import { hasAdminScope } from '@/lib/auth/roles';
import { useSession } from '@/lib/hooks/useSession';
import { useJobFeed } from '@/lib/jobs/use-job-feed';
import { TournamentProgressSchema } from '@/lib/orpc/schema/tournamentProgress';
import { formatCount, formatPercent } from '@/lib/kit/format/number';
import { orpc } from '@/lib/orpc/orpc';
import type {
  ProgressIssue,
  TournamentProgress,
} from '@/lib/orpc/schema/tournamentProgress';
import {
  CHECKS_WAITING_LINE,
  describeFetchProgress,
  describeIssueSubject,
  fetchedPercent,
  jobStageBadge,
} from '@/lib/tournaments/progress';

/** Refresh private issues and recover from a missing snapshot or connection. */
const REFRESH_MS = 5_000;

/**
 * How far a tournament's data has come: its matches and beatmaps being
 * fetched, then its automated checks and stats. It shows while anything is
 * in flight and updates itself until nothing is left, then reloads the page
 * so the fetched data shows. Admins also see what is retrying, failed or
 * stalled, with the error, for as long as it needs attention.
 */
export default function TournamentProgressPanel({
  tournamentId,
  initialProgress,
}: {
  tournamentId: number;
  /** From the page's render; null when it could not load. */
  initialProgress: TournamentProgress | null;
}) {
  const router = useRouter();
  const session = useSession();
  const isAdmin = hasAdminScope(session?.scopes ?? []);

  const { data, mutate } = useSWR(
    ['tournament-progress', tournamentId],
    () => orpc.tournaments.progress({ id: tournamentId }),
    {
      fallbackData: initialProgress ?? undefined,
      revalidateOnMount: !initialProgress,
      revalidateOnFocus: false,
      shouldRetryOnError: false,
    }
  );

  const status = useJobFeed(
    data?.inFlight ? `/live/tournaments/${tournamentId}` : null,
    TournamentProgressSchema,
    (snapshot) => {
      // Job errors come only from the authenticated request.
      void mutate(
        (previous) => ({
          ...snapshot,
          issues: previous?.issues,
          issueCount: previous?.issueCount,
        }),
        { revalidate: false }
      );
    }
  );

  useEffect(() => {
    if (initialProgress) void mutate(initialProgress, { revalidate: false });
  }, [initialProgress, mutate]);

  useEffect(() => {
    // A beatmap can go into backoff without changing any public count.
    // Keep the private request independent of the public socket updates.
    if (
      data?.inFlight === false ||
      (data?.inFlight && status === 'Live' && !isAdmin)
    )
      return;
    let disposed = false;
    const timer = window.setInterval(async () => {
      try {
        const fresh = await orpc.tournaments.progress({ id: tournamentId });
        if (disposed) return;
        void mutate(
          (current) =>
            status === 'Live' && current
              ? {
                  ...current,
                  issues: fresh.issues,
                  issueCount: fresh.issueCount,
                }
              : fresh,
          { revalidate: false }
        );
      } catch {
        // Keep the last snapshot until the next attempt.
      }
    }, REFRESH_MS);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [data?.inFlight, status, mutate, isAdmin, tournamentId]);

  // Once seen in flight, the panel stays until the page is left, so its
  // finished state shows instead of the panel vanishing.
  const [seenInFlight, setSeenInFlight] = useState(
    initialProgress?.inFlight ?? false
  );
  if (data?.inFlight && !seenInFlight) {
    setSeenInFlight(true);
  }

  // Refresh the match ledger once per changed batch, never per job. This
  // also catches matches completed between the server render and subscription.
  const previous = useRef(data);
  useEffect(() => {
    const before = previous.current;
    previous.current = data;
    if (!data || data === initialProgress) return;
    if (!before) {
      router.refresh();
      return;
    }
    if (
      (before.inFlight && !data.inFlight) ||
      JSON.stringify(before.matchFetches) !==
        JSON.stringify(data.matchFetches) ||
      (isAdmin &&
        (before.beatmaps.failed !== data.beatmaps.failed ||
          before.checks !== data.checks ||
          before.stats !== data.stats))
    ) {
      router.refresh();
    }
  }, [data, initialProgress, isAdmin, router]);

  if (!data) return null;

  const issues = isAdmin ? (data.issues ?? []) : [];
  const issueCount = isAdmin ? (data.issueCount ?? 0) : 0;
  if (!data.inFlight && !seenInFlight && issueCount === 0) {
    return null;
  }

  const hasProblems =
    issueCount > 0 ||
    data.matches.failed + data.beatmaps.failed > 0 ||
    data.checks === 'failed' ||
    data.stats === 'failed';
  const jobsHref = `/admin/jobs?tournament=${tournamentId}`;

  return (
    <Panel data-testid="tournament-progress">
      <SectionHeader
        icon={Activity}
        title="Tournament progress"
        meta={data.inFlight ? status : hasProblems ? 'Needs attention' : 'Done'}
        actions={
          isAdmin ? (
            <>
              {/* A phone's strip has room for the icon only. */}
              <IconButton
                asChild
                variant="outline"
                label="View jobs"
                icon={ListChecks}
                className="sm:hidden"
              >
                <Link href={jobsHref} />
              </IconButton>
              <Button
                asChild
                variant="outline"
                size="sm"
                icon={ListChecks}
                className="hidden sm:inline-flex"
              >
                <Link href={jobsHref}>View jobs</Link>
              </Button>
            </>
          ) : null
        }
      />
      <PanelBody className="space-y-3">
        <FetchBar label="Matches" progress={data.matches} />
        <FetchBar label="Beatmaps" progress={data.beatmaps} />
      </PanelBody>
      <RowList className="not-empty:border-t">
        <JobStageRow label="Automated checks" state={data.checks} />
        <JobStageRow label="Stats" state={data.stats} />
      </RowList>
      {issueCount > 0 ? (
        <IssueList issues={issues} issueCount={issueCount} />
      ) : null}
    </Panel>
  );
}

function FetchBar({
  label,
  progress,
}: {
  label: string;
  progress: TournamentProgress['matches'];
}) {
  const { total, inFlight } = progress;
  if (!total) return null;
  const percent = fetchedPercent(progress);
  const count = `${formatCount(total - inFlight)} of ${formatCount(total)}`;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2 text-sm tabular-nums">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground">
          {count} · {formatPercent(Math.floor(percent) / 100, { decimals: 0 })}
        </span>
      </div>
      <Progress
        value={percent}
        aria-label={label + ' processed'}
        aria-valuenow={percent}
        aria-valuetext={count}
      />
      {progress.notFound + progress.failed > 0 && !inFlight && (
        <p className="text-xs text-muted-foreground">
          {describeFetchProgress(progress)}
        </p>
      )}
    </div>
  );
}

/** A stage run by one job; left out when no job has run for it lately. */
function JobStageRow({
  label,
  state,
}: {
  label: string;
  state: TournamentProgress['checks'];
}) {
  if (state === 'none') return null;
  const badge = jobStageBadge(state);

  return (
    <RowListItem
      title={label}
      description={state === 'waiting' ? CHECKS_WAITING_LINE : undefined}
      trailing={badge ? <JobStateBadge state={badge} /> : null}
    />
  );
}

function IssueList({
  issues,
  issueCount,
}: {
  issues: ProgressIssue[];
  issueCount: number;
}) {
  return (
    <section aria-label="Needs attention" className="border-t">
      <SectionHeader
        level={3}
        icon={TriangleAlert}
        title="Needs attention"
        meta={
          issueCount > issues.length
            ? `${formatCount(issues.length)} of ${formatCount(issueCount)} shown`
            : formatCount(issueCount)
        }
      />
      <RowList>
        {issues.map((issue) => (
          <IssueRow
            key={`${issue.kind}:${issue.entityId ?? issue.jobId}`}
            issue={issue}
          />
        ))}
      </RowList>
    </section>
  );
}

function IssueRow({ issue }: { issue: ProgressIssue }) {
  const subject = describeIssueSubject(issue);
  const attempts =
    issue.attempts !== null && issue.maxAttempts !== null
      ? `attempt ${formatCount(issue.attempts)} of ${formatCount(issue.maxAttempts)}`
      : null;

  return (
    <RowListItem
      title={
        subject.href ? (
          <EntityLink href={subject.href}>{subject.title}</EntityLink>
        ) : (
          subject.title
        )
      }
      description={
        <span className="flex flex-col gap-0.5">
          <span className="wrap-anywhere">
            {issue.state === 'stalled'
              ? 'Waiting to be fetched with no job queued'
              : (issue.error ?? 'No error kept')}
          </span>
          {attempts || issue.nextAttempt ? (
            <span className="text-xs">
              {attempts}
              {attempts && issue.nextAttempt ? ' · ' : null}
              {issue.nextAttempt ? (
                <>
                  next at <Timestamp date={issue.nextAttempt} />
                </>
              ) : null}
            </span>
          ) : null}
        </span>
      }
      trailing={<JobStateBadge state={issue.state} />}
    />
  );
}
