import { and, asc, desc, eq, sql } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import type { DatabaseClient } from '@/lib/db';
import { getRankRangeBucketKey } from '@/lib/beatmaps/rankRange';
import type {
  BeatmapModDistribution,
  BeatmapPerformanceSummary,
  BeatmapScoreSample,
  BeatmapTopPerformer,
} from '@/lib/orpc/schema/beatmapStats';

import { summarizeRankRangeMods } from '../../beatmapStatsHelpers';
import { defaultRulesetSql } from '../../shared/defaultRuleset';
import {
  NORMALIZED_SCORE_MODS_SQL,
  joinScoreParents,
  scoreRatingJoin,
  type BeatmapFilters,
} from './filters';
import { toAccuracyFraction } from './summaries';

/** Verified scores surfaced by the beatmap page's score table. */
const TOP_PERFORMER_LIMIT = 25;

const SCORE_SAMPLE_LIMIT = 1000;

async function getTopPerformers(
  db: DatabaseClient,
  verifiedScoreFilter: BeatmapFilters['verifiedScoreFilter']
): Promise<BeatmapTopPerformer[]> {
  const rows = await joinScoreParents(
    db
      .select({
        player: {
          id: schema.players.id,
          osuId: schema.players.osuId,
          username: schema.players.username,
          country: schema.players.country,
          defaultRuleset: defaultRulesetSql(schema.players.id),
        },
        score: schema.gameScores.score,
        grade: schema.gameScores.grade,
        accuracy: schema.gameScores.accuracy,
        mods: schema.gameScores.mods,
        lazerMods: schema.gameScores.lazerMods,
        playedAt: schema.games.startTime,
        matchId: schema.matches.id,
        gameId: schema.games.id,
        scoreId: schema.gameScores.id,
        tournament: {
          id: schema.tournaments.id,
          name: schema.tournaments.name,
        },
      })
      .from(schema.gameScores)
      .$dynamic()
  )
    .innerJoin(
      schema.players,
      eq(schema.players.id, schema.gameScores.playerId)
    )
    .where(verifiedScoreFilter)
    .orderBy(desc(schema.gameScores.score))
    .limit(TOP_PERFORMER_LIMIT);
  return rows.map((row) => ({
    ...row,
    accuracy: toAccuracyFraction(row.accuracy),
  }));
}

export async function getBeatmapPerformance(
  db: DatabaseClient,
  { verifiedScoreFilter }: BeatmapFilters
) {
  const [
    modRows,
    topPerformers,
    scoreSampleRows,
    [performanceCounts],
    missBucketRows,
    gradeCountRows,
    rankRangeModRows,
  ] = await Promise.all([
    joinScoreParents(
      db
        .select({
          mods: schema.gameScores.mods,
          scoreCount: sql<number>`COUNT(*)`,
        })
        .from(schema.gameScores)
        .$dynamic()
    )
      .where(verifiedScoreFilter)
      .groupBy(schema.gameScores.mods)
      .orderBy(desc(sql`COUNT(*)`)),
    getTopPerformers(db, verifiedScoreFilter),
    // Deterministic scatter sample; rating_before is null without a processor adjustment
    joinScoreParents(
      db
        .select({
          scoreId: schema.gameScores.id,
          score: schema.gameScores.score,
          mods: schema.gameScores.mods,
          rating: schema.ratingAdjustments.ratingBefore,
          rankRangeLowerBound: schema.tournaments.rankRangeLowerBound,
        })
        .from(schema.gameScores)
        .$dynamic()
    )
      .leftJoin(schema.ratingAdjustments, scoreRatingJoin)
      .where(verifiedScoreFilter)
      .orderBy(sql`md5(${schema.gameScores.id}::text)`)
      .limit(SCORE_SAMPLE_LIMIT),
    // Miss-data scalar counts.
    joinScoreParents(
      db
        .select({
          scoreCount: sql<number>`COUNT(*)`,
          missDataScoreCount: sql<number>`COUNT(*) FILTER (WHERE ${schema.gameScores.statMiss} IS NOT NULL)`,
        })
        .from(schema.gameScores)
        .$dynamic()
    ).where(verifiedScoreFilter),
    // Miss buckets (5 = "5 or more"), only where miss data exists.
    joinScoreParents(
      db
        .select({
          misses: sql<number>`LEAST(${schema.gameScores.statMiss}, 5)`.as(
            'misses'
          ),
          scoreCount: sql<number>`COUNT(*)`,
        })
        .from(schema.gameScores)
        .$dynamic()
    )
      .where(
        and(verifiedScoreFilter, sql`${schema.gameScores.statMiss} IS NOT NULL`)
      )
      .groupBy(sql`misses`)
      .orderBy(asc(sql`misses`)),
    // Grade counts by persisted ScoreGrade ordinal.
    joinScoreParents(
      db
        .select({
          grade: schema.gameScores.grade,
          scoreCount: sql<number>`COUNT(*)`,
        })
        .from(schema.gameScores)
        .$dynamic()
    )
      .where(verifiedScoreFilter)
      .groupBy(schema.gameScores.grade)
      .orderBy(asc(schema.gameScores.grade)),
    // Bucketing stays in TS via summarizeRankRangeMods
    joinScoreParents(
      db
        .select({
          rankRangeLowerBound: schema.tournaments.rankRangeLowerBound,
          mods: NORMALIZED_SCORE_MODS_SQL.as('normalized_mods'),
          scoreCount: sql<number>`COUNT(*)`,
        })
        .from(schema.gameScores)
        .$dynamic()
    )
      .where(verifiedScoreFilter)
      .groupBy(schema.tournaments.rankRangeLowerBound, sql`normalized_mods`),
  ]);

  const totalModScores = modRows.reduce(
    (acc, row) => acc + Number(row.scoreCount),
    0
  );
  const modDistribution: BeatmapModDistribution[] = modRows.map((row) => ({
    mods: row.mods,
    scoreCount: Number(row.scoreCount),
    percentage:
      totalModScores > 0 ? (Number(row.scoreCount) / totalModScores) * 100 : 0,
  }));

  // The scatter sample draws from every verified score, regardless of mods.
  const scoreCount = Number(performanceCounts?.scoreCount ?? 0);
  const scoreSample: BeatmapScoreSample = {
    totalScoreCount: scoreCount,
    points: [...scoreSampleRows]
      .sort((left, right) => left.scoreId - right.scoreId)
      .map((row) => ({
        score: row.score,
        // Pre-match rating only; null is expected on recent data
        rating: row.rating != null ? Number(row.rating) : null,
        mods: row.mods,
        rankRange: getRankRangeBucketKey(row.rankRangeLowerBound) ?? 'open',
      })),
  };

  const performance: BeatmapPerformanceSummary = {
    scoreCount,
    missDataScoreCount: Number(performanceCounts?.missDataScoreCount ?? 0),
    missDistribution: missBucketRows.map((row) => ({
      misses: Number(row.misses),
      scoreCount: Number(row.scoreCount),
    })),
    gradeDistribution: gradeCountRows.map((row) => ({
      grade: row.grade,
      scoreCount: Number(row.scoreCount),
    })),
  };

  const rankRangeModDistribution = summarizeRankRangeMods(
    rankRangeModRows.map((row) => ({
      rankRangeLowerBound: row.rankRangeLowerBound,
      mods: Number(row.mods),
      scoreCount: Number(row.scoreCount),
    }))
  );

  return {
    modDistribution,
    topPerformers,
    scoreSample,
    performance,
    rankRangeModDistribution,
  };
}
