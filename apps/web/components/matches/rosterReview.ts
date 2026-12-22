import { VerificationStatus } from '@otr/core/osu';
import { validRosters, type RosterSides } from '@otr/core/osu/roster';
import { useRouter } from 'next/navigation';
import { useSWRConfig } from 'swr';

import { formatId } from '@/lib/kit/format/number';
import { orpc } from '@/lib/orpc/orpc';

import { matchJobsKey } from './useMatchJobs';

export type RosterReview = Awaited<
  ReturnType<typeof orpc.matches.admin.rosterReview>
>;

/** Joins names as "A, B, and C". */
export const playerNames = new Intl.ListFormat('en-US');

export const QUEUED_JOB_TEXT = {
  stats: 'A statistics update is queued.',
  checks: 'Automated checks are queued.',
} as const;

/** Everyone in the match's eligible games, by player ID. */
export function rosterPlayers(review: Pick<RosterReview, 'games'>) {
  return new Map(
    review.games.flatMap((g) =>
      g.scores.map(
        (s) =>
          [s.playerId, s.username || `Player #${formatId(s.playerId)}`] as const
      )
    )
  );
}

/** The split the site uses now: the admin's while it still fits the games,
 * or else the inferred one. Null when neither settles the match. */
export function currentSides(
  review: Pick<RosterReview, 'games' | 'decision' | 'inference'>
): RosterSides | null {
  if (review.decision && validRosters(review.games, review.decision))
    return review.decision;
  const status = review.inference?.status;
  return status === 'tournament' || status === 'match'
    ? (review.inference?.sides ?? null)
    : null;
}

/** Saves a match's rosters, refreshes what shows them, and says what the
 * server queued. */
export function useSaveRoster() {
  const router = useRouter();
  const { mutate } = useSWRConfig();
  return async (review: RosterReview, sides: RosterSides | null) => {
    await orpc.matches.admin.resolveRoster({
      matchId: review.id,
      revision: review.revision,
      sides,
    });
    void mutate(
      (key) =>
        Array.isArray(key) &&
        (key[0] === 'rosterIssues' || key[0] === 'tournamentRosters')
    );
    void mutate(['rosterReview', review.id], undefined, { revalidate: false });
    router.refresh();
    void mutate(matchJobsKey(review.id));
    return review.status === VerificationStatus.Verified &&
      review.tournamentStatus === VerificationStatus.Verified
      ? QUEUED_JOB_TEXT.stats
      : QUEUED_JOB_TEXT.checks;
  };
}
