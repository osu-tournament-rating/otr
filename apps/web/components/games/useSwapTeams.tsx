'use client';

import { Team, TeamType, VerificationStatus } from '@otr/core/osu';
import { swapRosterSide } from '@otr/core/osu/roster';
import { ArrowLeftRight, ArrowRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import {
  Fragment,
  useId,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from 'react';
import { toast } from 'sonner';
import { useSWRConfig } from 'swr';

import type { MenuAction } from '@/components/kit/controls/ActionMenu';
import { Button } from '@/components/kit/controls/Button';
import { ConfirmDialog } from '@/components/kit/controls/ConfirmDialog';
import { DialogTemplate } from '@/components/kit/controls/DialogTemplate';
import { RosterDialog } from '@/components/matches/RosterDialog';
import {
  currentSides,
  playerNames,
  QUEUED_JOB_TEXT,
  rosterPlayers,
  useSaveRoster,
} from '@/components/matches/rosterReview';
import { matchJobsKey } from '@/components/matches/useMatchJobs';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { getTeamTextColor } from '@/lib/kit/color/teams';
import { TEAM_LABELS } from '@/lib/kit/format/enum-labels';
import { orpc } from '@/lib/orpc/orpc';
import type { GameScore } from '@/lib/orpc/schema/match';
import { errorSaveToast, isRefusal } from '@/lib/utils/toasts';

const SKIP_CONFIRM_STORAGE_KEY = 'otr-swap-teams-confirm-dismissed';
const FAILED_TEXT = 'Failed to swap teams';

function skipsConfirm() {
  try {
    return localStorage.getItem(SKIP_CONFIRM_STORAGE_KEY) === 'true';
  } catch {
    // Storage throws when the browser blocks site data. Keep asking.
    return false;
  }
}

function skipConfirmFromNowOn() {
  try {
    localStorage.setItem(SKIP_CONFIRM_STORAGE_KEY, 'true');
  } catch {
    // Storage is unavailable, so the next swap asks again.
  }
}

type Swap = {
  /** What will change, for the confirmation. */
  description: ReactNode;
  /** Saves the swap and reports what changed. */
  run: () => Promise<void>;
};

type DetailRow = [label: string, value: ReactNode];

const REFETCH_ROW: DetailRow = ['After a refetch', 'Change is kept'];

/** What a swap changes, one labeled row per fact. */
function SwapDetails({ rows }: { rows: DetailRow[] }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2">
      {rows.map(([label, value]) => (
        <Fragment key={label}>
          <dt className="text-xs">{label}</dt>
          <dd className="break-words text-foreground">{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** Why nothing can be swapped, and whether assigning rosters would help. */
type Blocked = { reason: string; resolvable?: boolean };

/**
 * The admin's "Swap teams" on a score. A Team Vs score changes color. A head
 * to head score has no color, so its player changes sides in the match's
 * rosters, along with the players that move is tied to.
 */
export function useSwapTeams({
  score,
  playerName,
  gameNumber,
  matchId,
  teamType,
  lobbySize,
}: {
  score: GameScore;
  playerName: string;
  gameNumber: number;
  matchId: number;
  teamType: TeamType;
  lobbySize?: number;
}): { action: MenuAction | false; dialog: ReactNode } {
  const router = useRouter();
  const { mutate } = useSWRConfig();
  // The score on the page is stale until a refresh lands. A second swap
  // before then would start from the wrong team, so the item waits for it.
  const [refreshing, startRefresh] = useTransition();
  const refresh = () => startRefresh(() => router.refresh());
  const saveRoster = useSaveRoster();
  const checkboxId = useId();
  const starting = useRef(false);
  const [swap, setSwap] = useState<Swap | null>(null);
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const [resolving, setResolving] = useState(false);
  const [dontShowAgain, setDontShowAgain] = useState(false);

  const headToHead = teamType === TeamType.HeadToHead;
  const { team } = score;
  const hasColor = team === Team.Red || team === Team.Blue;

  function colorSwap(from: typeof Team.Red | typeof Team.Blue): Swap {
    const to = from === Team.Red ? Team.Blue : Team.Red;
    const target = TEAM_LABELS[to];
    return {
      description: (
        <SwapDetails
          rows={[
            ['Player', playerName],
            [
              'Team',
              <span key="team" className="inline-flex items-center gap-1.5">
                <span style={{ color: getTeamTextColor(from) }}>
                  {TEAM_LABELS[from]}
                </span>
                <ArrowRight
                  aria-hidden
                  className="size-3.5 text-muted-foreground"
                />
                <span className="sr-only"> to </span>
                <span style={{ color: getTeamTextColor(to) }}>{target}</span>
              </span>,
            ],
            ['Applies to', `Game ${gameNumber} only`],
            REFETCH_ROW,
          ]}
        />
      ),
      run: async () => {
        const { queued } = await orpc.scores.admin.swapTeam({
          id: score.id,
          from,
        });
        toast.success(`Moved ${playerName} to ${target}`, {
          description: [
            `Changed from ${TEAM_LABELS[from]} to ${target} in game ${gameNumber}.`,
            queued && QUEUED_JOB_TEXT[queued],
          ]
            .filter(Boolean)
            .join(' '),
        });
        refresh();
        if (queued) void mutate(matchJobsKey(matchId));
      },
    };
  }

  async function rosterSwap(): Promise<Swap | Blocked> {
    const review = await orpc.matches.admin.rosterReview({ matchId });
    const { playerId } = score;

    if (review.locked) {
      return {
        reason:
          review.tournamentStatus === VerificationStatus.Rejected
            ? "You can't edit rosters in a rejected tournament."
            : "You can't edit rosters for a rejected match.",
      };
    }
    if (
      !review.games.some(
        (game) =>
          game.id === score.gameId &&
          game.scores.some((s) => s.playerId === playerId)
      )
    ) {
      return {
        reason:
          'This score does not count toward the match, so it has no team. Check the game and score statuses.',
      };
    }

    const players = rosterPlayers(review);
    const names = (ids: number[]) =>
      playerNames.format(ids.map((id) => players.get(id)!));
    if (players.size === 2) {
      return {
        reason: `${names([...players.keys()])} are the only players in this match, so there are no teams to swap.`,
      };
    }

    const sides = currentSides(review);
    if (!sides) {
      return {
        reason: 'This match has no confirmed teams yet. Assign them first.',
        resolvable: true,
      };
    }
    const next = swapRosterSide(review.games, sides, playerId);
    if (!next) {
      return {
        reason:
          'Opponents must be on different teams, and the games in this match allow only one way to split the players.',
      };
    }

    const [own, opponents] = next.sides[0].includes(playerId)
      ? next.sides
      : [next.sides[1], next.sides[0]];
    const teammates = names(own.filter((id) => id !== playerId));
    const others = next.moved.filter((id) => id !== playerId);
    return {
      description: (
        <SwapDetails
          rows={[
            ['Player', playerName],
            ['New teammates', teammates],
            ['New opponents', names(opponents)],
            ['Also switching', names(others)],
            ['Applies to', 'Every game in this match'],
            REFETCH_ROW,
          ]}
        />
      ),
      run: async () => {
        const queued = await saveRoster(review, next.sides);
        toast.success(`Swapped teams for ${playerName}`, {
          description: `Now with ${teammates}, against ${names(opponents)}. ${names(others)} also switched sides. ${queued}`,
        });
      },
    };
  }

  async function start() {
    if (starting.current) return;
    starting.current = true;
    const loading = headToHead ? toast.loading('Checking rosters…') : null;
    try {
      const result = headToHead
        ? await rosterSwap()
        : hasColor
          ? colorSwap(team)
          : null;
      if (!result) return;
      if ('reason' in result) {
        setBlocked(result);
      } else if (skipsConfirm()) {
        await result.run();
      } else {
        setDontShowAgain(false);
        setSwap(result);
      }
    } catch (error) {
      errorSaveToast(error, FAILED_TEXT);
      // The page may be behind the server, so show what is stored now.
      refresh();
    } finally {
      if (loading !== null) toast.dismiss(loading);
      starting.current = false;
    }
  }

  const unavailable = headToHead
    ? lobbySize !== 1 && 'Head to head games have teams only in 1v1 tournaments'
    : !hasColor && 'This score has no team. Choose one in Edit score';

  return {
    action: (headToHead || teamType === TeamType.TeamVs) && {
      label: 'Swap teams',
      icon: ArrowLeftRight,
      group: 'admin',
      disabled: refreshing || Boolean(unavailable),
      description: unavailable || undefined,
      onSelect: () => void start(),
    },
    dialog: (
      <>
        <ConfirmDialog
          open={swap !== null}
          onOpenChange={(open) => {
            if (!open) setSwap(null);
          }}
          title="Swap teams?"
          description={swap?.description}
          tone="default"
          confirmLabel="Swap teams"
          pendingLabel="Swapping…"
          errorText={FAILED_TEXT}
          onConfirm={async () => {
            try {
              await swap?.run();
            } catch (error) {
              // What this dialog describes was refused, often because it is
              // out of date, so close it: opening it again reads what is
              // stored now. Any other failure can be retried from here.
              if (!isRefusal(error)) throw error;
              errorSaveToast(error);
              refresh();
              return;
            }
            if (dontShowAgain) skipConfirmFromNowOn();
          }}
        >
          <div className="flex items-center gap-2">
            <Checkbox
              id={checkboxId}
              checked={dontShowAgain}
              onCheckedChange={(checked) => setDontShowAgain(checked === true)}
            />
            <Label htmlFor={checkboxId}>Don&apos;t show this again</Label>
          </div>
        </ConfirmDialog>
        <DialogTemplate
          open={blocked !== null}
          onOpenChange={(open) => {
            if (!open) setBlocked(null);
          }}
          size="sm"
          title="Can't swap teams"
          footer={
            <>
              <Button variant="outline" onClick={() => setBlocked(null)}>
                Close
              </Button>
              {blocked?.resolvable ? (
                <Button
                  onClick={() => {
                    setBlocked(null);
                    setResolving(true);
                  }}
                >
                  Resolve rosters
                </Button>
              ) : null}
            </>
          }
        >
          <p className="text-sm">{blocked?.reason}</p>
        </DialogTemplate>
        {resolving ? (
          <RosterDialog matchId={matchId} onClose={() => setResolving(false)} />
        ) : null}
      </>
    ),
  };
}
