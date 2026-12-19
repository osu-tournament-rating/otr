import { and, eq, sql } from 'drizzle-orm';
import type { PgSelect } from 'drizzle-orm/pg-core';

import * as schema from '@otr/core/db/schema';
import { Mods, VerificationStatus } from '@otr/core/osu';

import {
  CHARTED_SCORE_MODS_MASK,
  STRIPPED_SCORE_MODS_MASK,
} from '../../beatmapStatsHelpers';

const NIGHTCORE_SQL = sql.raw(String(Mods.Nightcore));
const DOUBLE_TIME_SQL = sql.raw(String(Mods.DoubleTime));
const STRIPPED_MODS_SQL = sql.raw(String(STRIPPED_SCORE_MODS_MASK));
const CHARTED_MODS_SQL = sql.raw(String(CHARTED_SCORE_MODS_MASK));

// SQL mirror of isChartedScoreMods
const CHARTED_SCORE_MODS_FILTER = sql`(${schema.gameScores.mods} & ~${CHARTED_MODS_SQL}) = 0`;

// SQL mirror of normalizeScoreModsArithmetic
export const NORMALIZED_SCORE_MODS_SQL = sql<number>`
  CASE
    WHEN (${schema.gameScores.mods} & ${NIGHTCORE_SQL}) <> 0
      THEN ((${schema.gameScores.mods} & ~(${NIGHTCORE_SQL} | ${STRIPPED_MODS_SQL})) | ${DOUBLE_TIME_SQL})
    ELSE (${schema.gameScores.mods} & ~${STRIPPED_MODS_SQL})
  END`;

export const fullyVerifiedGame = and(
  eq(schema.tournaments.verificationStatus, VerificationStatus.Verified),
  eq(schema.matches.verificationStatus, VerificationStatus.Verified),
  eq(schema.games.verificationStatus, VerificationStatus.Verified)
)!;

export function beatmapFilters(beatmapId: number) {
  const verifiedGameFilter = and(
    eq(schema.games.beatmapId, beatmapId),
    fullyVerifiedGame
  );
  const verifiedScoreFilter = and(
    verifiedGameFilter,
    eq(schema.gameScores.verificationStatus, VerificationStatus.Verified)
  );

  // Only the percentile and quartile charts restrict the verified scores by mod.
  const chartedScoreFilter = and(
    verifiedScoreFilter,
    CHARTED_SCORE_MODS_FILTER
  );

  return {
    beatmapId,
    verifiedGameFilter,
    verifiedScoreFilter,
    chartedScoreFilter,
  };
}

export type BeatmapFilters = ReturnType<typeof beatmapFilters>;

// The scatter plot keeps scores without a rating, while the tier breakdown
// requires a pre-match rating. Both join the same adjustment.
export const scoreRatingJoin = and(
  eq(schema.ratingAdjustments.playerId, schema.gameScores.playerId),
  eq(schema.ratingAdjustments.matchId, schema.matches.id)
);

// Every score statistic needs the parent chain to check verification.
export function joinScoreParents<
  T extends PgSelect<(typeof schema.gameScores)['_']['name']>,
>(query: T) {
  return query
    .innerJoin(schema.games, eq(schema.games.id, schema.gameScores.gameId))
    .innerJoin(schema.matches, eq(schema.matches.id, schema.games.matchId))
    .innerJoin(
      schema.tournaments,
      eq(schema.tournaments.id, schema.matches.tournamentId)
    );
}
