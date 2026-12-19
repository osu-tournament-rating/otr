import { asc, desc, sql } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import type { DatabaseClient } from '@/lib/db';
import type {
  BeatmapModScoreDistribution,
  BeatmapScorePercentilePoint,
} from '@/lib/orpc/schema/beatmapStats';

import {
  TIER_BREAKDOWN_MAX_TIER_INDEX,
  TIER_RATING_BOUNDARIES,
} from '../../beatmapStatsHelpers';
import {
  NORMALIZED_SCORE_MODS_SQL,
  joinScoreParents,
  scoreRatingJoin,
  type BeatmapFilters,
} from './filters';
import {
  SCORE_DISTRIBUTION_MIN_GROUP_SIZE,
  scoreQuartiles,
  summarizeTiers,
} from './summaries';

// Ascending boundaries, so width_bucket returns an index into tierNames
const TIER_BOUNDARIES_SQL = sql.raw(
  `ARRAY[${TIER_RATING_BOUNDARIES.join(',')}]::float8[]`
);

// Clamps the bucket index so Elite Grandmaster groups with Grandmaster
const TIER_BREAKDOWN_MAX_TIER_INDEX_SQL = sql.raw(
  String(TIER_BREAKDOWN_MAX_TIER_INDEX)
);

const scoreColumns = {
  scoreCount: sql<number>`COUNT(*)`,
  minScore: sql<number>`MIN(${schema.gameScores.score})`,
  p20Score: sql<number>`PERCENTILE_CONT(0.20) WITHIN GROUP (ORDER BY ${schema.gameScores.score})`,
  p25Score: sql<number>`PERCENTILE_CONT(0.25) WITHIN GROUP (ORDER BY ${schema.gameScores.score})`,
  medianScore: sql<number>`PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ${schema.gameScores.score})`,
  p75Score: sql<number>`PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY ${schema.gameScores.score})`,
  maxScore: sql<number>`MAX(${schema.gameScores.score})`,
};

export async function getScoreDistributions(
  db: DatabaseClient,
  { chartedScoreFilter }: BeatmapFilters
) {
  const [scoreDistributionRows, [cdfRow], tierBreakdownRows] =
    await Promise.all([
      // Quartile summary of charted-mod scores per normalized combination.
      joinScoreParents(
        db
          .select({
            mods: NORMALIZED_SCORE_MODS_SQL.as('normalized_mods'),
            ...scoreColumns,
          })
          .from(schema.gameScores)
          .$dynamic()
      )
        .where(chartedScoreFilter)
        .groupBy(sql`normalized_mods`)
        .having(
          sql`COUNT(*) >= ${sql.raw(String(SCORE_DISTRIBUTION_MIN_GROUP_SIZE))}`
        )
        .orderBy(desc(sql`COUNT(*)`), asc(sql`normalized_mods`)),
      // Score CDF: one interpolated quantile per whole percentile, 0..100
      joinScoreParents(
        db
          .select({
            scores: sql<
              number[] | null
            >`PERCENTILE_CONT((SELECT ARRAY_AGG(g / 100.0 ORDER BY g) FROM generate_series(0, 100) AS g)) WITHIN GROUP (ORDER BY ${schema.gameScores.score})`,
            scoreCount: sql<number>`COUNT(*)`,
          })
          .from(schema.gameScores)
          .$dynamic()
      ).where(chartedScoreFilter),
      // Quartiles per rating tier; the inner join drops unrated scores rather than
      // falling back to player_ratings
      joinScoreParents(
        db
          .select({
            tierIndex:
              sql<number>`LEAST(width_bucket(${schema.ratingAdjustments.ratingBefore}, ${TIER_BOUNDARIES_SQL}), ${TIER_BREAKDOWN_MAX_TIER_INDEX_SQL})`.as(
                'tier_index'
              ),
            ...scoreColumns,
            minAccuracy: sql<number | null>`MIN(${schema.gameScores.accuracy})`,
            p20Accuracy: sql<
              number | null
            >`PERCENTILE_CONT(0.20) WITHIN GROUP (ORDER BY ${schema.gameScores.accuracy}) FILTER (WHERE ${schema.gameScores.accuracy} IS NOT NULL)`,
            p25Accuracy: sql<
              number | null
            >`PERCENTILE_CONT(0.25) WITHIN GROUP (ORDER BY ${schema.gameScores.accuracy}) FILTER (WHERE ${schema.gameScores.accuracy} IS NOT NULL)`,
            medianAccuracy: sql<
              number | null
            >`PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ${schema.gameScores.accuracy}) FILTER (WHERE ${schema.gameScores.accuracy} IS NOT NULL)`,
            p75Accuracy: sql<
              number | null
            >`PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY ${schema.gameScores.accuracy}) FILTER (WHERE ${schema.gameScores.accuracy} IS NOT NULL)`,
            maxAccuracy: sql<number | null>`MAX(${schema.gameScores.accuracy})`,
          })
          .from(schema.gameScores)
          .$dynamic()
      )
        .innerJoin(schema.ratingAdjustments, scoreRatingJoin)
        .where(chartedScoreFilter)
        .groupBy(sql`tier_index`)
        .orderBy(asc(sql`tier_index`)),
    ]);

  const scoreDistribution: BeatmapModScoreDistribution[] =
    scoreDistributionRows.map((row) => ({
      mods: Number(row.mods),
      ...scoreQuartiles(row),
    }));
  const chartedScoreCount = Number(cdfRow?.scoreCount ?? 0);
  const scorePercentiles: BeatmapScorePercentilePoint[] =
    chartedScoreCount > 0 && cdfRow?.scores != null
      ? cdfRow.scores.map((score, percentile) => ({
          percentile,
          score: Math.round(Number(score)),
        }))
      : [];

  return {
    scoreDistribution,
    scorePercentiles,
    chartedScoreCount,
    tierBreakdown: summarizeTiers(tierBreakdownRows, chartedScoreCount),
  };
}
