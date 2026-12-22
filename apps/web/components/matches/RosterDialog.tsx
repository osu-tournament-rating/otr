'use client';

import { CircleCheck, CircleHelp, Lock, Merge, Swords } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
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
import { findRosterConflicts } from '@otr/core/osu/roster-conflicts';
import { TeamType, VerificationStatus } from '@otr/core/osu';
import { Button } from '@/components/kit/controls/Button';
import { DialogTemplate } from '@/components/kit/controls/DialogTemplate';
import { ConfirmDialog } from '@/components/kit/controls/ConfirmDialog';
import { Callout } from '@/components/kit/feedback/Callout';
import { EntityLink } from '@/components/kit/tables/EntityLink';
import { Skeleton } from '@/components/ui/skeleton';
import SectionError from '@/components/error/SectionError';
import { errorSaveToast } from '@/lib/utils/toasts';
import { formatCount, formatCountOf, formatId } from '@/lib/kit/format/number';
import { TEAM_TYPE_LABELS } from '@/lib/kit/format/enum-labels';
import { orpc } from '@/lib/orpc/orpc';
import type { CalloutTone } from '@/lib/kit/feedback/callout';
import type { KitIcon } from '@/lib/kit/layout/icon';
import {
  ConflictRows,
  conflictReason,
  GameTable,
  type ConflictRow,
} from './RosterGames';
import {
  TeamCards,
  TeammateChoice,
  type Orientation,
  type RosterGroup,
} from './RosterTeams';

const playerNames = new Intl.ListFormat('en-US');

type Review = Awaited<ReturnType<typeof orpc.matches.admin.rosterReview>>;
type Notice = {
  tone: CalloutTone;
  icon?: KitIcon;
  title: string;
  body?: ReactNode;
  rows?: ConflictRow[];
};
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
          <div
            role="status"
            aria-label="Loading rosters"
            className="flex flex-col gap-4"
          >
            <Skeleton className="h-20" />
            <div className="grid grid-cols-2 gap-3">
              <Skeleton className="h-28" />
              <Skeleton className="h-28" />
            </div>
          </div>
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
  // The server found one complete split without an admin.
  const automatic =
    !!review.inference?.sides && review.inference.status !== 'confirmed';
  const conflict = review.inference?.status === 'conflict';
  const found = valid
    ? review.decision
    : automatic
      ? review.inference?.sides
      : null;
  // Team colors list red first. Put the lowest player ID on Team 1, as the
  // groups do, or the groups after the first would land on the wrong side.
  const saved = found ? normalizeRosters(found) : null;
  const [orientations, choose] = useState<(Orientation | null)[]>(
    () =>
      groups?.map(([one], i) =>
        i === 0
          ? 0
          : saved
            ? saved[0].includes(one[0]!)
              ? 0
              : 1
            : (review.inference?.orientations?.[i] ?? null)
      ) ?? []
  );
  // What was saved or inferred before any edit, to mark in the choices.
  const [initial] = useState(orientations);
  const [adjusting, setAdjusting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [destination, setDestination] = useState<string | null>(null);
  const follow = (href: string) => (event: { preventDefault: () => void }) => {
    if (dirty) {
      event.preventDefault();
      setDestination(href);
      setDiscard(true);
    } else onClose();
  };
  const [clearing, setClearing] = useState(false);

  const sides: RosterSides = [[], []];
  groups?.forEach((group, i) => {
    const side = orientations[i];
    if (side == null) return;
    sides[side].push(...group[0]);
    sides[side === 0 ? 1 : 0].push(...group[1]);
  });
  const tooLarge =
    review.maximum != null &&
    sides.some((side) => side.length > review.maximum!);
  const blocked = conflict && groups?.length === 1;
  const preview =
    blocked || tooLarge ? null : scoreRosters(review.games, sides);
  const current = preview ? normalizeRosters(sides) : null;
  const changed =
    !!review.issue ||
    JSON.stringify(current) !== JSON.stringify(review.decision);
  const unsupportedMode = review.games.some(
    (g) => g.teamType !== TeamType.HeadToHead && g.teamType !== TeamType.TeamVs
  );
  const opponentsConflict =
    !groups && !review.locked && !unsupportedMode && review.supported;
  const mismatch = useMemo(
    () => (opponentsConflict ? findRosterConflicts(review.games) : null),
    [opponentsConflict, review.games]
  );
  const solo = players.size === 2;
  // Colors or a head-to-head game already identify both opponents. A merge or
  // a cleared decision still waits for an admin. An automatic hold does not.
  const knownOpponents =
    solo &&
    !review.decision &&
    (review.inference?.status === 'duel' ||
      review.inference?.status === 'native') &&
    review.issue !== 'merge' &&
    review.issue !== 'cleared';
  const canAssign =
    !blocked &&
    !(knownOpponents && !review.issue) &&
    !unsupportedMode &&
    review.supported &&
    !review.locked &&
    !!groups?.length;
  const canClear = !!review.decision && !review.locked;
  const name = (id: number) => players.get(id) ?? `Player #${formatId(id)}`;
  const limitHref = `/admin/rosters?tournamentId=${review.tournamentId}`;
  const limitLink = (
    <EntityLink
      href={limitHref}
      onNavigate={follow(limitHref)}
      variant="inline"
    >
      roster limit
    </EntityLink>
  );
  const gameLink = (
    id: number,
    inline = false,
    label = inline ? 'game' : 'Game'
  ) => {
    const href = `/matches/${review.id}?gameId=${id}`;
    return (
      <EntityLink
        href={href}
        onNavigate={follow(href)}
        variant={inline ? 'inline' : 'default'}
        wrap
      >
        {label} #{formatId(id)}
      </EntityLink>
    );
  };
  const usable =
    review.games.length > 0 &&
    !review.locked &&
    !unsupportedMode &&
    review.supported;
  const placements = (groups ?? []).map((sides, i): RosterGroup => {
    const members = new Set(sides.flat());
    const start = initial[i];
    return {
      sides,
      orientation: orientations[i] ?? null,
      gameIds: review.games
        .filter((g) => g.scores.some((s) => members.has(s.playerId)))
        .map((g) => g.id),
      initial:
        start == null
          ? undefined
          : { orientation: start, label: valid ? 'Saved' : 'Inferred' },
    };
  });
  // Teams that are already saved or inferred stay closed until asked for.
  const settled = automatic || !!valid;
  const questions = placements.flatMap((group, index) =>
    canAssign &&
    index > 0 &&
    (adjusting ||
      (!settled &&
        (!!review.decision || review.inference?.orientations?.[index] == null)))
      ? [{ group, index }]
      : []
  );
  const canAdjust = canAssign && settled && !adjusting && placements.length > 1;
  const open = placements.filter((g) => g.orientation === null);
  const question = `Who was on the same team as ${playerNames.format((groups?.[0]?.[0] ?? []).map(name))}?`;

  const conflictIds = new Set(mismatch?.gameIds);
  const conflictGames = review.games.filter((g) => conflictIds.has(g.id));
  const related = conflict ? (review.conflict?.related ?? []) : [];
  const flagged = new Set(
    mismatch
      ? conflictGames.flatMap((g) => g.scores.map((s) => s.playerId))
      : related.flatMap((r) => r.playerIds)
  );
  const shownSides = !usable
    ? null
    : groups
      ? sides
      : mismatch?.sides[0].length
        ? mismatch.sides
        : null;
  const known = new Set(mismatch?.sides.flat());
  const unknown =
    mismatch && known.size
      ? [...players.keys()].filter((id) => !known.has(id))
      : [];
  const oversized = sides.map(
    (side) => review.maximum != null && side.length > review.maximum
  );
  const alone = placements.slice(1).map((g) => g.sides.flat().map(name));
  const elsewhere = alone.length
    ? `${alone.length === 1 ? playerNames.format(alone[0]!) : 'Some players'} played only each other here, so their teams come from team colors or other matches.`
    : null;
  const notice = describe();

  /** The one callout: the first problem that applies, and how to fix it. */
  function describe(): Notice | null {
    if (review.locked)
      return {
        tone: 'warning',
        icon: Lock,
        title:
          review.tournamentStatus === VerificationStatus.Rejected
            ? "You can't edit rosters in a rejected tournament"
            : "You can't edit rosters for a rejected match",
      };
    if (!review.games.length)
      return {
        tone: 'warning',
        title: 'This match has no games to check',
        body: `A game needs two ${review.status === VerificationStatus.Verified ? 'verified' : 'verified or pre-verified'} scores. Check the game and score statuses.`,
      };
    if (unsupportedMode)
      return {
        tone: 'warning',
        title: "You can't save rosters for this match",
        body: `Every game must be ${TEAM_TYPE_LABELS[TeamType.HeadToHead]} or ${TEAM_TYPE_LABELS[TeamType.TeamVs]}.`,
      };
    if (!review.supported)
      return {
        tone: 'info',
        icon: CircleCheck,
        title: 'Every game already has teams',
      };
    if (!groups) {
      if (!mismatch)
        return {
          tone: 'danger',
          icon: Swords,
          title: "These games don't fit two teams",
          body: 'Players who faced each other must be on different teams. Check who played in each game.',
        };
      const count = conflictGames.length;
      const total = formatCountOf(review.games.length, 'game');
      return {
        tone: 'danger',
        title:
          mismatch.minimum < count
            ? `At least ${formatCount(mismatch.minimum)} of these ${formatCountOf(count, 'game')} ${mismatch.minimum === 1 ? 'is' : 'are'} wrong`
            : `${formatCount(count)} of ${total} ${count === 1 ? "doesn't" : "don't"} fit ${known.size ? 'these' : 'two'} teams`,
        body: "Look for an extra game, a missing score or a player who wasn't in this match.",
        rows: conflictGames.map((g) => ({
          key: g.id,
          players: g.scores.map((s) => name(s.playerId)),
          reason: conflictReason(g, mismatch.sides),
          link: gameLink(g.id, true, 'Game'),
        })),
      };
    }
    if (conflict)
      return related.length
        ? {
            tone: 'danger',
            title: `Teammates in this match played each other in ${related.length === 1 ? 'another match' : `${formatCount(related.length)} other matches`}`,
            body: 'A player stays on one team for the whole tournament. Check who played in each match.',
            rows: related.map((r) => ({
              key: r.matchId,
              players: r.playerIds.map(name),
              reason: 'Teammates here',
              link: (
                <EntityLink
                  href={`/matches/${r.matchId}`}
                  onNavigate={follow(`/matches/${r.matchId}`)}
                  variant="inline"
                >
                  Match #{formatId(r.matchId)}
                </EntityLink>
              ),
            })),
          }
        : {
            tone: 'danger',
            title: "These teams don't fit the rest of the tournament",
            body: (
              <>
                A player stays on one team for the whole tournament. Check the
                other matches and the {limitLink}.
              </>
            ),
          };
    if (tooLarge) {
      const team = oversized[0] ? 0 : 1;
      return {
        tone: 'danger',
        title: `Team ${team + 1} has ${formatCountOf(sides[team].length, 'player')}, but the limit is ${formatCount(review.maximum!)}`,
        body: <>Choose different teams or change the {limitLink}.</>,
      };
    }
    if (review.decision && !valid)
      return {
        tone: 'warning',
        title: 'The saved teams no longer match the games',
        body: 'Check both teams, then save them again.',
      };
    if (solo) {
      if (knownOpponents)
        return {
          tone: 'info',
          icon: CircleCheck,
          title: 'These opponents are already known',
          body: review.issue
            ? 'The games show that these players faced each other. The next statistics update takes this match out of the queue. Confirm to do it now.'
            : 'The games show that these players faced each other.',
        };
      if (valid && !review.issue)
        return {
          tone: 'info',
          icon: CircleCheck,
          title: 'Opponents confirmed',
        };
      const sameColor = review.games.every(
        (g) =>
          g.teamType === TeamType.TeamVs &&
          g.scores[0]?.team === g.scores[1]?.team
      );
      const matchHref = `/matches/${review.id}`;
      return {
        tone: 'warning',
        icon: CircleHelp,
        title: 'Did these players face each other?',
        body: (
          <>
            {sameColor
              ? 'Both had the same team color in every game.'
              : review.issue === 'merge'
                ? 'This match was merged, so an admin must check it.'
                : review.issue === 'cleared'
                  ? 'An admin cleared the saved rosters.'
                  : "The team colors don't show it."}{' '}
            If they weren&apos;t opponents,{' '}
            <EntityLink
              href={matchHref}
              onNavigate={follow(matchHref)}
              variant="inline"
            >
              open the match
            </EntityLink>{' '}
            and reject the scores or games that don&apos;t belong.
          </>
        ),
      };
    }
    if (review.issue === 'merge' && !dirty)
      return {
        tone: 'warning',
        icon: Merge,
        title: 'This match was merged',
        body: `Check that both teams are right. ${automatic && elsewhere ? elsewhere : ''}`,
      };
    if (questions.length)
      return open.length
        ? {
            tone: 'warning',
            icon: CircleHelp,
            title: question,
            body:
              review.inference?.status === 'limit'
                ? 'There are too many possible teams to check automatically. Use the team sheet.'
                : 'Use the team sheet.',
          }
        : { tone: 'info', icon: CircleCheck, title: question };
    if (valid && !review.issue)
      return { tone: 'info', icon: CircleCheck, title: 'Teams confirmed' };
    return {
      tone: 'info',
      title: 'Check these teams, then confirm them',
      body: elsewhere ?? 'They come from who played each other in this match.',
    };
  }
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
            ? 'Rosters saved. A statistics update is queued.'
            : 'Rosters saved. Automated checks are queued.'
      );
      void mutate(
        (key) =>
          Array.isArray(key) &&
          (key[0] === 'rosterIssues' || key[0] === 'tournamentRosters')
      );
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
                    : automatic && !dirty
                      ? 'Confirm rosters'
                      : 'Save rosters'}
              </Button>
            )}
          </>
        }
      >
        {notice && (
          <Callout
            tone={notice.tone}
            icon={notice.icon}
            title={notice.title}
            action={
              canAdjust ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={saving}
                  onClick={() => setAdjusting(true)}
                >
                  Adjust teams
                </Button>
              ) : undefined
            }
          >
            {notice.body || notice.rows || questions.length > 0 ? (
              <div className="space-y-3">
                {notice.body && <p>{notice.body}</p>}
                {notice.rows && (
                  <ConflictRows label="Conflicts" rows={notice.rows} />
                )}
                {questions.length > 0 && (
                  <>
                    {notice.title !== question && (
                      <p className="font-semibold">{question}</p>
                    )}
                    {questions.map(({ group, index }) => (
                      <TeammateChoice
                        key={index}
                        group={group}
                        question={question}
                        name={name}
                        gameLink={(id) => gameLink(id, true)}
                        disabled={saving}
                        onChoose={(orientation) => {
                          choose((old) =>
                            old.map((v, i) => (i === index ? orientation : v))
                          );
                          setDirty(true);
                        }}
                      />
                    ))}
                  </>
                )}
              </div>
            ) : null}
          </Callout>
        )}
        {shownSides && (
          <TeamCards
            sides={shownSides}
            solo={solo}
            name={name}
            score={preview}
            flagged={flagged}
            oversized={oversized}
            open={open}
          />
        )}
        {unknown.length > 0 && (
          <p className="flex items-start gap-2 text-sm">
            <CircleHelp
              aria-hidden
              className="mt-0.5 size-4 shrink-0 text-warning"
            />
            <span className="min-w-0 break-words">
              The games don&apos;t show a team for{' '}
              {playerNames.format(unknown.map(name))}.
            </span>
          </p>
        )}
        <p
          role="status"
          className={
            preview?.ties ? 'text-xs text-muted-foreground' : 'sr-only'
          }
        >
          {preview && (
            <>
              <span className="sr-only">
                {preview.first === preview.second
                  ? 'Draw,'
                  : `${teamLabel(preview.first > preview.second ? 0 : 1)} wins`}{' '}
                {formatCount(Math.max(preview.first, preview.second))} to{' '}
                {formatCount(Math.min(preview.first, preview.second))}.{' '}
              </span>
              {preview.ties > 0 &&
                `${formatCountOf(preview.ties, 'tied game')} not counted.`}
            </>
          )}
        </p>
        {review.games.length > conflictGames.length && (
          <details>
            <summary className="cursor-pointer text-sm font-medium">
              {formatCountOf(review.games.length, 'game')}
            </summary>
            <GameTable
              games={review.games}
              sides={mismatch ? mismatch.sides : solo ? null : sides}
              conflicts={conflictIds}
              name={name}
              gameLink={(id) => gameLink(id)}
            />
          </details>
        )}
      </DialogTemplate>
      <ConfirmDialog
        open={discard}
        onOpenChange={(open) => {
          setDiscard(open);
          if (!open) setDestination(null);
        }}
        title="Discard roster changes?"
        description="You will lose your changes to this match."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        onConfirm={() => {
          onClose();
          if (destination) router.push(destination);
        }}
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
