import { and, eq, inArray, sql } from 'drizzle-orm';

import type { DatabaseClient } from '@/lib/db';
import * as schema from '@otr/core/db/schema';
import {
  PlayerCompactSchema,
  type PlayerFrequency,
} from '@/lib/orpc/schema/playerStats';
import { Ruleset, ScoringType, VerificationStatus } from '@otr/core/osu';

import { defaultRulesetSql } from '../shared/defaultRuleset';
import { dateFilters, type DateBounds } from './dates';
import { buildFrequencyMap, type MatchStatsRow, toNumber } from './aggregates';

const playerCompactColumns = {
  id: schema.players.id,
  osuId: schema.players.osuId,
  username: schema.players.username,
  country: schema.players.country,
  defaultRuleset: defaultRulesetSql(schema.players.id),
} as const;

const MAX_FREQUENCY_RESULTS = 10;

/**
 * {@link MatchStatsRow.lost}, from the match's rosters. The stats worker
 * counts a tournament's losses by the same rule, so the profile agrees with
 * the tournament stats for a player who played for more than one team.
 */
const matchLostSql = sql<boolean>`NOT ${schema.playerMatchStats.won} AND EXISTS (
  SELECT 1
  FROM match_rosters own
  JOIN match_rosters other
    ON other.match_id = own.match_id AND other.team <> own.team
  WHERE own.match_id = ${schema.playerMatchStats.matchId}
    AND ${schema.playerMatchStats.playerId} = ANY(own.roster)
    AND other.score > own.score
)`;

export async function getPlayerMatchRows(
  db: DatabaseClient,
  playerId: number,
  resolvedRuleset: Ruleset,
  bounds: DateBounds
) {
  const matchFilters = [
    eq(schema.playerMatchStats.playerId, playerId),
    eq(schema.tournaments.ruleset, resolvedRuleset),
    ...dateFilters(schema.matches.startTime, bounds),
  ];

  return db
    .select({
      stats: schema.playerMatchStats,
      matchStartTime: schema.matches.startTime,
      tournamentId: schema.matches.tournamentId,
      lost: matchLostSql,
    })
    .from(schema.playerMatchStats)
    .innerJoin(
      schema.matches,
      eq(schema.matches.id, schema.playerMatchStats.matchId)
    )
    .innerJoin(
      schema.tournaments,
      eq(schema.tournaments.id, schema.matches.tournamentId)
    )
    .where(and(...matchFilters));
}

export async function getPlayerFrequencies(
  db: DatabaseClient,
  matchStatsRows: MatchStatsRow[]
) {
  const teammateFrequencyMap = buildFrequencyMap(matchStatsRows, 'teammateIds');
  const opponentFrequencyMap = buildFrequencyMap(matchStatsRows, 'opponentIds');

  const [frequentTeammates, frequentOpponents] = await Promise.all([
    hydrateFrequencies(db, teammateFrequencyMap),
    hydrateFrequencies(db, opponentFrequencyMap),
  ]);

  return { frequentTeammates, frequentOpponents };
}

export async function getPlayerModStats(
  db: DatabaseClient,
  playerId: number,
  resolvedRuleset: Ruleset,
  bounds: DateBounds
) {
  const modFilters = [
    eq(schema.gameScores.playerId, playerId),
    eq(schema.gameScores.verificationStatus, VerificationStatus.Verified),
    eq(schema.tournaments.ruleset, resolvedRuleset),
    eq(schema.games.scoringType, ScoringType.ScoreV2),
    ...dateFilters(schema.games.startTime, bounds),
  ];

  const modStatsRows = await db
    .select({
      mods: schema.gameScores.mods,
      count: sql<number>`COUNT(*)`,
      averageScore: sql<number>`AVG(${schema.gameScores.score})`,
    })
    .from(schema.gameScores)
    .innerJoin(schema.games, eq(schema.games.id, schema.gameScores.gameId))
    .innerJoin(schema.matches, eq(schema.matches.id, schema.games.matchId))
    .innerJoin(
      schema.tournaments,
      eq(schema.tournaments.id, schema.matches.tournamentId)
    )
    .where(and(...modFilters))
    .groupBy(schema.gameScores.mods);

  return modStatsRows.map((row) => ({
    mods: row.mods,
    count: toNumber(row.count),
    averageScore: toNumber(row.averageScore),
  }));
}

const hydrateFrequencies = async (
  db: DatabaseClient,
  frequencyMap: Map<number, number>
): Promise<PlayerFrequency[]> => {
  if (frequencyMap.size === 0) {
    return [];
  }

  const ordered = Array.from(frequencyMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_FREQUENCY_RESULTS);

  const ids = ordered.map(([id]) => id);

  const players = await db
    .select(playerCompactColumns)
    .from(schema.players)
    .where(inArray(schema.players.id, ids));

  const playerMap = new Map<number, PlayerFrequency['player']>(
    players.map((entry) => {
      const parsed = PlayerCompactSchema.parse(entry);
      return [parsed.id, parsed];
    })
  );

  return ordered
    .map(([id, frequency]) => {
      const player = playerMap.get(id);
      if (!player) {
        return null;
      }

      return {
        player,
        frequency,
      } satisfies PlayerFrequency;
    })
    .filter((entry): entry is PlayerFrequency => entry !== null);
};
