import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';

import type { DatabaseClient } from '@/lib/db';
import * as schema from '@otr/core/db/schema';
import {
  PlayerStatsSchema,
  type PlayerStats,
} from '@/lib/orpc/schema/playerStats';
import { Ruleset } from '@otr/core/osu';
import { buildTierProgress } from '@/lib/utils/tierProgress';

import { defaultRulesetSql } from '../shared/defaultRuleset';
import { resolveDateBounds, type PlayerHistoryFilters } from './dates';
import { buildMatchAggregates, toNumber } from './aggregates';
import { getPlayerRatingHistory } from './ratings';
import {
  getPlayerMatchRows,
  getPlayerFrequencies,
  getPlayerModStats,
} from './matchStats';

const VALID_RULESETS = new Set<Ruleset>([
  Ruleset.Osu,
  Ruleset.Taiko,
  Ruleset.Catch,
  Ruleset.ManiaOther,
  Ruleset.Mania4k,
  Ruleset.Mania7k,
]);

export async function loadPlayerStats(
  db: DatabaseClient,
  playerId: number,
  input: PlayerHistoryFilters
) {
  const [player] = await db
    .select({
      id: schema.players.id,
      osuId: schema.players.osuId,
      username: schema.players.username,
      country: schema.players.country,
      restricted: schema.players.restricted,
      defaultRuleset: defaultRulesetSql(schema.players.id),
    })
    .from(schema.players)
    .where(eq(schema.players.id, playerId))
    .limit(1);

  if (!player) {
    throw new ORPCError('NOT_FOUND', { message: 'Player not found' });
  }

  const playerDefaultRuleset = VALID_RULESETS.has(player.defaultRuleset)
    ? player.defaultRuleset
    : Ruleset.Osu;

  const resolvedRuleset =
    input.ruleset != null && VALID_RULESETS.has(input.ruleset)
      ? (input.ruleset as Ruleset)
      : playerDefaultRuleset;
  const bounds = resolveDateBounds(input.dateMin, input.dateMax);

  const { ratingRow, activity, adjustments, totalAdjustmentCount } =
    await getPlayerRatingHistory(db, playerId, resolvedRuleset, bounds);
  const matchStatsRows = await getPlayerMatchRows(
    db,
    playerId,
    resolvedRuleset,
    bounds
  );
  const { matchStats, matchesPlayed, matchesWon, tournamentsPlayed } =
    buildMatchAggregates(matchStatsRows, adjustments, ratingRow, bounds);

  const { frequentTeammates, frequentOpponents } = await getPlayerFrequencies(
    db,
    matchStatsRows
  );
  const modStats = await getPlayerModStats(
    db,
    playerId,
    resolvedRuleset,
    bounds
  );

  const compact = {
    id: player.id,
    osuId: player.osuId,
    username: player.username,
    country: player.country,
    defaultRuleset: playerDefaultRuleset,
  };
  const ratingStats = ratingRow
    ? {
        ruleset: ratingRow.ruleset as Ruleset,
        rating: toNumber(ratingRow.rating),
        volatility: toNumber(ratingRow.volatility),
        percentile: toNumber(ratingRow.percentile),
        globalRank: ratingRow.globalRank,
        countryRank: ratingRow.countryRank,
        player: compact,
        tournamentsPlayed,
        matchesPlayed,
        winRate: matchesPlayed > 0 ? matchesWon / matchesPlayed : null,
        tierProgress: buildTierProgress(toNumber(ratingRow.rating))
          .tierProgress,
        adjustments,
        isProvisional: totalAdjustmentCount < 10,
        lastMatchTime: activity?.lastMatchTime ?? null,
        inactive: !activity?.active,
      }
    : null;

  const response: PlayerStats = {
    playerInfo: { ...compact, restricted: player.restricted },
    ruleset: resolvedRuleset,
    rating: ratingStats,
    matchStats,
    modStats,
    frequentTeammates,
    frequentOpponents,
    tournamentPerformanceStats: null,
  };

  return PlayerStatsSchema.parse(response);
}
