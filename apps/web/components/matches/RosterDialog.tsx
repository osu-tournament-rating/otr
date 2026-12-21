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
import { orpc } from '@/lib/orpc/orpc';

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
            title="Rosters could not load"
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
          ? 'Roster decision cleared'
          : review.status === VerificationStatus.Verified &&
              review.tournamentStatus === VerificationStatus.Verified
            ? 'Rosters saved and statistics queued'
            : 'Rosters saved and checks queued'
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
          review.decision && !review.locked ? (
            <Button
              size="sm"
              variant="destructive"
              disabled={saving}
              onClick={() => setClearing(true)}
            >
              Clear decision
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
              Cancel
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
          <Callout tone="warning">The match or tournament is rejected.</Callout>
        ) : !review.games.length ? (
          <Callout tone="warning">
            No eligible games have two active scores. Check the individual games
            first.
          </Callout>
        ) : unsupportedMode ? (
          <Callout tone="warning">
            Check the game modes first. Only head-to-head and team vs games
            support roster decisions.
          </Callout>
        ) : !review.supported ? (
          <Callout>
            These games already have team assignments from osu!.
          </Callout>
        ) : !groups ? (
          <Callout tone="warning" title="Conflicting opponents">
            The players cannot be split into two teams. Check the scores and
            game verification before saving.
          </Callout>
        ) : (
          <>
            {review.issue === 'merge' && (
              <Callout tone="warning">
                This match includes games from a merged lobby. Confirm the
                combined rosters.
              </Callout>
            )}
            {review.decision && !valid && (
              <Callout tone="warning">
                The players have changed since the last decision. Confirm the
                updated rosters.
              </Callout>
            )}
            <div className="flex items-center gap-1.5 text-sm font-medium">
              <Users aria-hidden className="size-4 text-muted-foreground" />
              {solo ? 'Opponents' : 'Team assignments'}
              <InfoButton label="About team assignments" side="top">
                Players in the same game must be opponents. Saving leaves osu!
                colors and verification unchanged.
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
              <div className="divide-y border-y">
                {groups.slice(1).map(([first, second], index) => {
                  const root = first[0]!,
                    i = index + 1;
                  return (
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 py-2"
                      key={root}
                    >
                      <div className="min-w-0 flex-1 text-sm break-words">
                        <span className="font-medium">
                          Assign {first.map(name).join(', ')}
                        </span>
                        <div className="text-xs text-muted-foreground">
                          Against {second.map(name).join(', ')}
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
                          aria-label={`Team for ${name(root)}`}
                          className="max-w-full"
                        >
                          <SelectValue placeholder="Choose team" />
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
              className="flex flex-wrap items-center gap-2 border-t pt-3 text-sm"
            >
              <Trophy className="size-4 text-muted-foreground" aria-hidden />
              {preview ? (
                <>
                  <span className="font-semibold tabular-nums">
                    {formatCount(preview.first)}–{formatCount(preview.second)}
                  </span>
                  <span className="break-words">
                    {preview.first === preview.second
                      ? 'Draw'
                      : `${teamLabel(preview.first > preview.second ? 0 : 1)} wins`}
                  </span>
                  {preview.ties > 0 && (
                    <span className="text-muted-foreground">
                      · {formatCountOf(preview.ties, 'tied game')}
                    </span>
                  )}
                </>
              ) : (
                <span className="text-muted-foreground">
                  Assign the remaining players to preview the result.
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
                      .join(' vs ')}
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
        title="Discard your changes?"
        description="Your roster changes have not been saved."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        onConfirm={onClose}
      />
      <ConfirmDialog
        open={clearing}
        onOpenChange={setClearing}
        title="Clear roster decision?"
        description="The match will return to the roster queue. Its verification will stay unchanged."
        confirmLabel="Clear decision"
        onConfirm={() => save(null)}
      />
    </>
  );
}
