import { desc, eq, sql } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import type { DatabaseClient } from '@/lib/db';
import { Ruleset } from '@otr/core/osu';

import { playerColumns } from '../shared/beatmapDetails';

const normalizeStatNumber = (value: number) =>
  Number.isFinite(value) ? value : 0;

async function getPlayerStatsRows(db: DatabaseClient, tournamentId: number) {
  return db
    .select({
      id: schema.playerTournamentStats.id,
      playerId: schema.playerTournamentStats.playerId,
      tournamentId: schema.playerTournamentStats.tournamentId,
      matchesPlayed: schema.playerTournamentStats.matchesPlayed,
      matchesWon: schema.playerTournamentStats.matchesWon,
      matchesLost: schema.playerTournamentStats.matchesLost,
      gamesPlayed: schema.playerTournamentStats.gamesPlayed,
      gamesWon: schema.playerTournamentStats.gamesWon,
      gamesLost: schema.playerTournamentStats.gamesLost,
      averageMatchCost: schema.playerTournamentStats.averageMatchCost,
      averageRatingDelta: schema.playerTournamentStats.averageRatingDelta,
      averageScore: schema.playerTournamentStats.averageScore,
      averagePlacement: schema.playerTournamentStats.averagePlacement,
      averageAccuracy: schema.playerTournamentStats.averageAccuracy,
      teammateIds: schema.playerTournamentStats.teammateIds,
      matchWinRate: schema.playerTournamentStats.matchWinRate,

      player: playerColumns,
      ratingBefore: sql<number>`
    (
      SELECT ra.rating_before
      FROM rating_adjustments ra
      INNER JOIN matches m2 ON m2.id = ra.match_id
      WHERE ra.player_id = ${schema.players.id}
        AND m2.tournament_id = ${schema.playerTournamentStats.tournamentId}
      ORDER BY ra.timestamp ASC
      LIMIT 1
    )
  `,
      ratingAfter: sql<number>`
    (
      SELECT ra.rating_after
      FROM rating_adjustments ra
      INNER JOIN matches m2 ON m2.id = ra.match_id
      WHERE ra.player_id = ${schema.players.id}
        AND m2.tournament_id = ${schema.playerTournamentStats.tournamentId}
      ORDER BY ra.timestamp DESC
      LIMIT 1
    )
  `,
    })
    .from(schema.playerTournamentStats)
    .leftJoin(
      schema.players,
      eq(schema.players.id, schema.playerTournamentStats.playerId)
    )
    .where(eq(schema.playerTournamentStats.tournamentId, tournamentId))
    .orderBy(desc(schema.playerTournamentStats.averageMatchCost));
}

export async function getTournamentPlayerStats(
  db: DatabaseClient,
  tournamentId: number
) {
  const rows = await getPlayerStatsRows(db, tournamentId);
  return rows.map(normalizePlayerStats);
}

function normalizePlayerStats(
  stat: Awaited<ReturnType<typeof getPlayerStatsRows>>[number]
) {
  return {
    ...stat,
    averageMatchCost: normalizeStatNumber(stat.averageMatchCost),
    averageRatingDelta: normalizeStatNumber(stat.averageRatingDelta),
    averageScore: Math.trunc(normalizeStatNumber(stat.averageScore)),
    averagePlacement: normalizeStatNumber(stat.averagePlacement),
    averageAccuracy: normalizeStatNumber(stat.averageAccuracy),
    teammateIds: stat.teammateIds ?? [],
    ratingBefore: stat.ratingBefore ?? 0,
    ratingAfter: stat.ratingAfter ?? 0,

    player: stat.player ?? {
      id: -1,
      osuId: -1,
      username: 'Unknown',
      country: '',
      defaultRuleset: Ruleset.Osu,
    },
  };
}
