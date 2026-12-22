'use client';

import { Users, Trophy, Swords } from 'lucide-react';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import useSWR, { useSWRConfig } from 'swr';
import { toast } from 'sonner';
import {
  rosterComponents,
  validRosters,
  scoreRosters,
  normalizeRosters,
  type RosterSides,
} from '@otr/core/osu/roster';
import { TeamType, VerificationStatus } from '@otr/core/osu';
import { Button } from '@/components/kit/controls/Button';
import { DialogTemplate } from '@/components/kit/controls/DialogTemplate';
import { ConfirmDialog } from '@/components/kit/controls/ConfirmDialog';
import { Callout } from '@/components/kit/feedback/Callout';
import { InfoButton } from '@/components/kit/layout/InfoButton';
import { EntityLink } from '@/components/kit/tables/EntityLink';
import { Badge } from '@/components/kit/status/Badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import SectionError from '@/components/error/SectionError';
import { errorSaveToast } from '@/lib/utils/toasts';
import { formatCount, formatCountOf, formatId } from '@/lib/kit/format/number';
import { TEAM_TYPE_LABELS } from '@/lib/kit/format/enum-labels';
import { orpc } from '@/lib/orpc/orpc';

const playerNames = new Intl.ListFormat('en-US');

type Review = Awaited<ReturnType<typeof orpc.matches.admin.rosterReview>>;
type Props = { matchId: number; onClose: () => void };

export function RosterDialog({ matchId, onClose }: Props) {
  const { data, error, isValidating, mutate } = useSWR(
    ['rosterReview', matchId],
    () => orpc.matches.admin.rosterReview({ matchId }),
    {
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      dedupingInterval: 0,
      shouldRetryOnError: false,
    }
  );
  if (!data || error || isValidating)
    return (
      <DialogTemplate
        open
        title="Resolve rosters"
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        {error ? (
          <SectionError
            size="compact"
            title="Could not load rosters"
            retrying={isValidating}
            onRetry={() => void mutate()}
          />
        ) : (
          <Skeleton className="h-32" aria-label="Loading rosters" />
        )}
      </DialogTemplate>
    );
  return <RosterEditor key={data.revision} review={data} onClose={onClose} />;
}

function RosterEditor({
  review,
  onClose,
}: {
  review: Review;
  onClose: () => void;
}) {
  const router = useRouter();
  const { mutate } = useSWRConfig();
  const players = new Map(
    review.games.flatMap((g) =>
      g.scores.map(
        (s) =>
          [s.playerId, s.username || `Player #${formatId(s.playerId)}`] as const
      )
    )
  );
  const groups = rosterComponents(review.games);
  const valid = review.decision && validRosters(review.games, review.decision);
  const saved = valid ? review.decision : null;
  const [orientations, choose] = useState<(0 | 1 | null)[]>(
    () =>
      groups?.map(([one], i) =>
        i === 0 ? 0 : saved ? (saved[0].includes(one[0]!) ? 0 : 1) : null
      ) ?? []
  );
  const [saving, setSaving] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [dirty, setDirty] = useState(false);

  const sides: RosterSides = [[], []];
  groups?.forEach((group, i) => {
    const side = orientations[i];
    if (side == null) return;
    sides[side].push(...group[0]);
    sides[side === 0 ? 1 : 0].push(...group[1]);
  });
  const preview = scoreRosters(review.games, sides);
  const current = preview ? normalizeRosters(sides) : null;
  const changed =
    !!review.issue ||
    JSON.stringify(current) !== JSON.stringify(review.decision);
  const unsupportedMode = review.games.some(
    (g) => g.teamType !== TeamType.HeadToHead && g.teamType !== TeamType.TeamVs
  );
  const canAssign =
    !unsupportedMode && review.supported && !review.locked && !!groups?.length;
  const canClear = !!review.decision && !review.locked;
  const solo = players.size === 2;
  const name = (id: number) => players.get(id) ?? `Player #${formatId(id)}`;
  async function save(next: RosterSides | null) {
    if (saving) return;
    setSaving(true);
    try {
      await orpc.matches.admin.resolveRoster({
        matchId: review.id,
        revision: review.revision,
        sides: next,
      });
      toast.success(
        !next
          ? 'Rosters cleared'
          : review.status === VerificationStatus.Verified &&
              review.tournamentStatus === VerificationStatus.Verified
            ? 'o!TR saved the rosters and queued a statistics update.'
            : 'o!TR saved the rosters and queued automated checks.'
      );
      void mutate((key) => Array.isArray(key) && key[0] === 'rosterIssues');
      void mutate(['rosterReview', review.id], undefined, {
        revalidate: false,
      });
      router.refresh();
      onClose();
    } catch (e) {
      errorSaveToast(e);
      setClearing(false);
    } finally {
      setSaving(false);
    }
  }
  const teamLabel = (i: 0 | 1) => (solo ? name(sides[i][0]!) : `Team ${i + 1}`);
  return (
    <>
      <DialogTemplate
        open
        size="lg"
        title="Resolve rosters"
        description={review.name || `Match #${formatId(review.id)}`}
        onOpenChange={(open) => {
          if (!open && !saving) {
            if (dirty) setDiscard(true);
            else onClose();
          }
        }}
        footerStart={
          canClear ? (
            <Button
              size="sm"
              variant="destructive"
              disabled={saving}
              onClick={() => setClearing(true)}
            >
              Clear rosters
            </Button>
          ) : undefined
        }
        footer={
          <>
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => (dirty ? setDiscard(true) : onClose())}
            >
              {canAssign || canClear ? 'Cancel' : 'Close'}
            </Button>
            {canAssign && (
              <Button
                pending={saving && !clearing}
                disabled={!current || !changed || saving}
                onClick={() => {
                  if (current) void save(current);
                }}
              >
                {saving
                  ? 'Saving…'
                  : solo
                    ? 'Confirm opponents'
                    : 'Save rosters'}
              </Button>
            )}
          </>
        }
      >
        {review.locked ? (
          <Callout tone="warning">
            {review.tournamentStatus === VerificationStatus.Rejected
              ? "You can't edit rosters in a rejected tournament."
              : "You can't edit rosters for a rejected match."}
          </Callout>
        ) : !review.games.length ? (
          <Callout tone="warning">
            {review.status === VerificationStatus.Verified
              ? 'No verified game has two verified scores.'
              : 'No eligible game has two verified or pre-verified scores.'}{' '}
            Check the game and score statuses.
          </Callout>
        ) : unsupportedMode ? (
          <Callout tone="warning">
            You can save rosters only for{' '}
            {TEAM_TYPE_LABELS[TeamType.HeadToHead]} and{' '}
            {TEAM_TYPE_LABELS[TeamType.TeamVs]} games.
          </Callout>
        ) : !review.supported ? (
          <Callout>All eligible games have team assignments.</Callout>
        ) : !groups ? (
          <Callout tone="warning" title="Conflicting opponents">
            Check the players and scores in each game. Opponents must play on
            different teams.
          </Callout>
        ) : (
          <>
            {(review.issue === 'merge' || (review.decision && !valid)) && (
              <Callout tone="warning">
                {review.decision &&
                  !valid &&
                  'The saved rosters no longer match the eligible games. '}
                {review.issue === 'merge'
                  ? 'Check both rosters for the merged match.'
                  : 'Check the team sheet.'}
              </Callout>
            )}
            <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
              <Users aria-hidden className="size-4 text-muted-foreground" />
              {solo ? 'Opponents' : 'Team assignments'}
              <InfoButton
                label={solo ? 'About opponents' : 'About team assignments'}
                side="top"
              >
                Team colors and verification statuses stay the same.
              </InfoButton>
              {valid && !review.issue && (
                <Badge size="sm" variant="outline">
                  Confirmed
                </Badge>
              )}
            </div>
            <div className="grid grid-cols-2 gap-4">
              {([0, 1] as const).map((i) => (
                <div className="min-w-0" key={i}>
                  {!solo && (
                    <div className="mb-1 text-xs text-muted-foreground">
                      Team {i + 1}
                    </div>
                  )}
                  <ul className="space-y-1">
                    {sides[i].map((id) => (
                      <li key={id} className="min-w-0 text-sm break-words">
                        <EntityLink href={`/players/${id}`} wrap>
                          {name(id)}
                        </EntityLink>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            {groups.length > 1 && (
              <div className="divide-y border-t">
                {groups.slice(1).map(([first, second], index) => {
                  const i = index + 1;
                  const label = `Team for ${playerNames.format(first.map(name))}`;
                  const opponentsId = `roster-opponents-${review.id}-${first[0]}`;
                  return (
                    <div
                      className="flex flex-col gap-2 pt-3 not-last:pb-3 sm:flex-row sm:items-center sm:justify-between"
                      key={first[0]}
                    >
                      <div className="min-w-0 text-sm break-words">
                        <span className="font-medium">{label}</span>
                        <div
                          id={opponentsId}
                          className="text-xs text-muted-foreground"
                        >
                          {playerNames.format(second.map(name))}{' '}
                          {second.length === 1 ? 'joins' : 'join'} the other
                          team.
                        </div>
                      </div>
                      <Select
                        disabled={saving}
                        value={orientations[i]?.toString() ?? ''}
                        onValueChange={(value) => {
                          choose((old) =>
                            old.map((v, j) =>
                              j === i ? (value === '0' ? 0 : 1) : v
                            )
                          );
                          setDirty(true);
                        }}
                      >
                        <SelectTrigger
                          aria-label={label}
                          aria-describedby={opponentsId}
                          className="w-full sm:w-40 sm:shrink-0"
                        >
                          <SelectValue placeholder="Choose a team" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="0">Team 1</SelectItem>
                          <SelectItem value="1">Team 2</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  );
                })}
              </div>
            )}
            <div
              role="status"
              className="flex items-center gap-2 border-t pt-3 text-sm"
            >
              <Trophy
                className="size-4 shrink-0 text-muted-foreground"
                aria-hidden
              />
              {preview ? (
                <span className="min-w-0 break-words">
                  {preview.first === preview.second
                    ? 'Draw,'
                    : `${teamLabel(preview.first > preview.second ? 0 : 1)} wins`}{' '}
                  <span className="font-semibold whitespace-nowrap tabular-nums">
                    {formatCount(Math.max(preview.first, preview.second))} to{' '}
                    {formatCount(Math.min(preview.first, preview.second))}
                  </span>
                  {preview.ties > 0 && (
                    <span className="text-muted-foreground">
                      {' '}
                      · {formatCountOf(preview.ties, 'tied game')}
                    </span>
                  )}
                </span>
              ) : (
                <span className="text-muted-foreground">
                  Choose teams to see the score.
                </span>
              )}
            </div>
          </>
        )}
        {review.games.length > 0 && (
          <details className="group">
            <summary className="cursor-pointer text-sm font-medium">
              <Swords
                className="mr-1.5 inline size-4 text-muted-foreground"
                aria-hidden
              />
              {formatCountOf(review.games.length, 'eligible game')}
            </summary>
            <ul className="mt-2 divide-y">
              {review.games.map((g) => (
                <li
                  key={g.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                >
                  <EntityLink href={`/matches/${review.id}?gameId=${g.id}`}>
                    Game #{formatId(g.id)}
                  </EntityLink>
                  <span className="text-right break-words text-muted-foreground tabular-nums">
                    {g.scores
                      .map((s) => `${name(s.playerId)} ${formatCount(s.score)}`)
                      .join(' versus ')}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </DialogTemplate>
      <ConfirmDialog
        open={discard}
        onOpenChange={setDiscard}
        title="Discard roster changes?"
        description="You will lose your changes to this match."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        onConfirm={onClose}
      />
      <ConfirmDialog
        open={clearing}
        onOpenChange={setClearing}
        title="Clear the saved rosters?"
        description="The match returns to Roster issues. Its verification status stays the same."
        confirmLabel="Clear rosters"
        onConfirm={() => save(null)}
      />
    </>
  );
}
