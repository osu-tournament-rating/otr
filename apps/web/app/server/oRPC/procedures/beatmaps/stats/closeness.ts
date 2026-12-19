import { and, eq, not, sql } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { Ruleset, TeamType } from '@otr/core/osu';
import { summarizeCloseness } from '@/lib/beatmaps/closeness';
import type { DatabaseClient } from '@/lib/db';
import type { BeatmapClosenessSummary } from '@/lib/orpc/schema/beatmapStats';

import {
  fullyVerifiedGame,
  joinScoreParents,
  type BeatmapFilters,
} from './filters';

export async function getBeatmapCloseness(
  db: DatabaseClient,
  { beatmapId, verifiedGameFilter }: BeatmapFilters
): Promise<BeatmapClosenessSummary> {
  // Team Vs games the closeness summary skips, held out only by verification.
  // Rosters exist only for fully verified games, so teams are counted from scores
  const excludedClosenessGames = joinScoreParents(
    db.select({ gameId: schema.games.id }).from(schema.gameScores).$dynamic()
  )
    .where(
      and(
        eq(schema.games.beatmapId, beatmapId),
        eq(schema.games.teamType, TeamType.TeamVs),
        not(fullyVerifiedGame)
      )
    )
    .groupBy(schema.games.id)
    .having(sql`COUNT(DISTINCT ${schema.gameScores.team}) = 2`)
    .as('excluded_closeness_games');

  const [closenessGameRows, excludedClosenessGameRows] = await Promise.all([
    // Equal rosters and a non-zero losing score keep ln(winning / losing) defined.
    // The cohort key reads games.ruleset, which routinely disagrees with beatmaps.ruleset
    db
      .select({
        logRatio: sql<number>`LN(MAX(${schema.gameRosters.score})::float8 / MIN(${schema.gameRosters.score}))`,
        ruleset: schema.games.ruleset,
        teamSize: sql<number>`LEAST(MAX(cardinality(${schema.gameRosters.roster})), 5)`,
      })
      .from(schema.gameRosters)
      .innerJoin(schema.games, eq(schema.games.id, schema.gameRosters.gameId))
      .innerJoin(schema.matches, eq(schema.matches.id, schema.games.matchId))
      .innerJoin(
        schema.tournaments,
        eq(schema.tournaments.id, schema.matches.tournamentId)
      )
      .where(
        and(verifiedGameFilter, eq(schema.games.teamType, TeamType.TeamVs))
      )
      .groupBy(schema.games.id, schema.games.ruleset)
      .having(
        sql`COUNT(*) = 2
          AND MAX(cardinality(${schema.gameRosters.roster})) = MIN(cardinality(${schema.gameRosters.roster}))
          AND MIN(${schema.gameRosters.score}) > 0`
      ),
    db
      .select({ gameCount: sql<number>`COUNT(*)` })
      .from(excludedClosenessGames),
  ]);

  const closenessSummary = summarizeCloseness(
    closenessGameRows.map((row) => ({
      logRatio: Number(row.logRatio),
      ruleset: row.ruleset as Ruleset,
      teamSize: Number(row.teamSize),
    })),
    Number(excludedClosenessGameRows[0]?.gameCount ?? 0)
  );
  // meanZ and shrunkZ stay internal; the interval already carries the uncertainty
  return {
    gameCount: closenessSummary.gameCount,
    excludedUnverifiedGameCount: closenessSummary.excludedUnverifiedGameCount,
    cohort: closenessSummary.cohort,
    reliability: closenessSummary.reliability,
    percentile: closenessSummary.percentile,
    percentileInterval: closenessSummary.percentileInterval,
    bins: closenessSummary.bins,
    baselineZDeciles: closenessSummary.baselineZDeciles
      ? [...closenessSummary.baselineZDeciles]
      : null,
    games: closenessSummary.games,
  };
}
