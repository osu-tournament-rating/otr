import type * as schema from '@otr/core/db/schema';
import type { PlayerRatingAdjustment } from '@/lib/orpc/schema/playerStats';
import { RatingAdjustmentType } from '@otr/core/osu';

import type { DateBounds } from './dates';

type PlayerRatingRow = typeof schema.playerRatings.$inferSelect;
type PlayerMatchStatsRow = typeof schema.playerMatchStats.$inferSelect;

export const toNumber = (value: unknown, fallback = 0): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export interface MatchStatsRow {
  stats: PlayerMatchStatsRow;
  matchStartTime: string | null;
  tournamentId: number;
  /**
   * The player did not win, and another team won more games than a team they
   * played for. A draw is neither won nor lost.
   */
  lost: boolean;
}

const computeBestWinStreak = (rows: MatchStatsRow[]): number => {
  if (!rows.length) {
    return 0;
  }

  const sorted = [...rows].sort((a, b) => {
    const aTime = a.matchStartTime ? new Date(a.matchStartTime).getTime() : 0;
    const bTime = b.matchStartTime ? new Date(b.matchStartTime).getTime() : 0;
    return aTime - bTime;
  });

  let streak = 0;
  let best = 0;

  for (const row of sorted) {
    if (row.stats.won) {
      streak += 1;
      best = Math.max(best, streak);
    } else {
      streak = 0;
    }
  }

  return best;
};

const getEarliestMatchStart = (rows: MatchStatsRow[]): string | null => {
  const timestamps = rows
    .map((row) => row.matchStartTime)
    .filter((value): value is string => Boolean(value))
    .sort();

  return timestamps[0] ?? null;
};

const getLatestMatchStart = (rows: MatchStatsRow[]): string | null => {
  const timestamps = rows
    .map((row) => row.matchStartTime)
    .filter((value): value is string => Boolean(value))
    .sort();

  return timestamps[timestamps.length - 1] ?? null;
};

export const buildMatchAggregates = (
  rows: MatchStatsRow[],
  adjustments: PlayerRatingAdjustment[],
  ratingRow: PlayerRatingRow | null | undefined,
  bounds: DateBounds
) => {
  const matchesPlayed = rows.length;
  const matchesWon = rows.reduce(
    (accumulator, row) => accumulator + (row.stats.won ? 1 : 0),
    0
  );
  const matchesLost = rows.filter((row) => row.lost).length;

  const gamesWon = rows.reduce(
    (accumulator, row) => accumulator + row.stats.gamesWon,
    0
  );
  const gamesLost = rows.reduce(
    (accumulator, row) => accumulator + row.stats.gamesLost,
    0
  );
  const gamesPlayed = rows.reduce(
    (accumulator, row) => accumulator + row.stats.gamesPlayed,
    0
  );

  const sumMatchCost = rows.reduce(
    (accumulator, row) => accumulator + toNumber(row.stats.matchCost),
    0
  );
  const sumAverageScore = rows.reduce(
    (accumulator, row) => accumulator + toNumber(row.stats.averageScore),
    0
  );
  const sumAverageMisses = rows.reduce(
    (accumulator, row) => accumulator + toNumber(row.stats.averageMisses),
    0
  );
  const sumAverageAccuracy = rows.reduce(
    (accumulator, row) => accumulator + toNumber(row.stats.averageAccuracy),
    0
  );
  const sumAveragePlacement = rows.reduce(
    (accumulator, row) => accumulator + toNumber(row.stats.averagePlacement),
    0
  );

  const averageMatchCostAggregate =
    matchesPlayed > 0 ? sumMatchCost / matchesPlayed : 0;
  const matchAverageScoreAggregate =
    matchesPlayed > 0 ? sumAverageScore / matchesPlayed : 0;
  const matchAverageMissesAggregate =
    matchesPlayed > 0 ? sumAverageMisses / matchesPlayed : 0;
  const matchAverageAccuracyAggregate =
    matchesPlayed > 0 ? sumAverageAccuracy / matchesPlayed : 0;
  const averageGamesPlayedAggregate =
    matchesPlayed > 0 ? gamesPlayed / matchesPlayed : 0;
  const averagePlacingAggregate =
    matchesPlayed > 0 ? sumAveragePlacement / matchesPlayed : 0;

  let ratingGained = 0;
  let highestRating: number | null = null;

  if (adjustments.length > 0) {
    const firstAdjustment = adjustments[0];
    const lastAdjustment = adjustments[adjustments.length - 1];
    // An initial rating's ratingBefore is a placeholder 0, so the gain starts from the rating it set
    const startingRating =
      firstAdjustment.adjustmentType === RatingAdjustmentType.Initial
        ? firstAdjustment.ratingAfter
        : firstAdjustment.ratingBefore;

    ratingGained =
      toNumber(lastAdjustment.ratingAfter) - toNumber(startingRating);

    highestRating = adjustments.reduce((max, adjustment) => {
      const ratingAfter = toNumber(adjustment.ratingAfter);
      return Number.isFinite(ratingAfter) ? Math.max(max, ratingAfter) : max;
    }, Number.NEGATIVE_INFINITY);

    if (!Number.isFinite(highestRating)) {
      highestRating = null;
    }
  } else if (ratingRow) {
    highestRating = toNumber(ratingRow.rating);
  }

  const periodStart =
    adjustments[0]?.timestamp ??
    getEarliestMatchStart(rows) ??
    bounds.start ??
    null;

  const periodEnd =
    adjustments[adjustments.length - 1]?.timestamp ??
    getLatestMatchStart(rows) ??
    bounds.end ??
    null;

  const matchStats = matchesPlayed
    ? {
        averageMatchCostAggregate,
        highestRating,
        ratingGained,
        gamesWon,
        gamesLost,
        gamesPlayed,
        matchesWon,
        matchesLost,
        matchesPlayed,
        gameWinRate: gamesPlayed > 0 ? gamesWon / gamesPlayed : 0,
        matchWinRate: matchesPlayed > 0 ? matchesWon / matchesPlayed : 0,
        bestWinStreak: computeBestWinStreak(rows),
        matchAverageScoreAggregate,
        matchAverageMissesAggregate,
        matchAverageAccuracyAggregate,
        averageGamesPlayedAggregate,
        averagePlacingAggregate,
        periodStart,
        periodEnd,
      }
    : null;

  const tournamentsPlayed = new Set(rows.map((row) => row.tournamentId)).size;

  return {
    matchStats,
    matchesPlayed,
    matchesWon,
    tournamentsPlayed,
  } as const;
};

export const buildFrequencyMap = (
  rows: MatchStatsRow[],
  key: 'teammateIds' | 'opponentIds'
) => {
  const map = new Map<number, number>();

  for (const row of rows) {
    for (const id of row.stats[key]) {
      if (id === row.stats.playerId) {
        continue;
      }

      map.set(id, (map.get(id) ?? 0) + 1);
    }
  }

  return map;
};
