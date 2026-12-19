import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { call } from '@orpc/server';
import { eq, inArray, like } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { Mods, RatingAdjustmentType, Ruleset } from '@otr/core/osu';

import {
  createTestDb,
  seedTournamentTree,
  testDatabaseUrl,
} from '../../__tests__/test-utils';
import { getTournament } from '../../tournamentsProcedures';
import { createPlaceholderBeatmap } from '../beatmapPlaceholders';

const OSU_ID = 991_248_600;
const NAME = 'tournament-details-scope-';

describe.skipIf(!testDatabaseUrl)('tournament detail scope', () => {
  const { db, pool } = createTestDb(testDatabaseUrl!);
  let tournamentId: number;
  async function remove() {
    await db
      .delete(schema.tournaments)
      .where(like(schema.tournaments.name, NAME + '%'));
    await db.delete(schema.players).where(eq(schema.players.osuId, OSU_ID));
    await db.delete(schema.beatmaps).where(eq(schema.beatmaps.osuId, OSU_ID));
  }
  beforeAll(async () => {
    await remove();
    const [player] = await db
      .insert(schema.players)
      .values({ osuId: OSU_ID })
      .returning({ id: schema.players.id });
    const playerId = player.id;
    const [map] = await db
      .insert(schema.beatmaps)
      .values(createPlaceholderBeatmap(OSU_ID, Ruleset.Osu))
      .returning({ id: schema.beatmaps.id });
    const target = await seedTournamentTree(db, {
      name: NAME + 'target',
      osuIdBase: OSU_ID,
      matches: 2,
      playerId,
    });
    const other = await seedTournamentTree(db, {
      name: NAME + 'other',
      osuIdBase: OSU_ID + 10,
      matches: 2,
      playerId,
    });
    tournamentId = target.tournamentId;
    await db
      .insert(schema.joinPooledBeatmaps)
      .values(
        [target, other].map((row) => ({
          pooledBeatmapsId: map.id,
          tournamentsPooledInId: row.tournamentId,
        }))
      );
    await db
      .update(schema.games)
      .set({ beatmapId: map.id })
      .where(inArray(schema.games.id, [...target.gameIds, ...other.gameIds]));
    // No scores have been verified. Only the target tournament uses Hidden.
    await db
      .update(schema.gameScores)
      .set({ mods: Mods.Hidden })
      .where(inArray(schema.gameScores.id, target.scoreIds));
    const [rating] = await db
      .insert(schema.playerRatings)
      .values({
        playerId,
        ruleset: Ruleset.Osu,
        rating: 1040,
        volatility: 200,
        percentile: 0.5,
        globalRank: 1,
        countryRank: 1,
      })
      .returning({ id: schema.playerRatings.id });
    // Other tournament matches bracket this tournament's two adjustments.
    const order = [other.matchIds[0], ...target.matchIds, other.matchIds[1]];
    await db.insert(schema.ratingAdjustments).values(
      order.map((matchId, i) => ({
        playerId,
        playerRatingId: rating.id,
        matchId,
        adjustmentType: RatingAdjustmentType.Match,
        ruleset: Ruleset.Osu,
        timestamp: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
        ratingBefore: 1000 + 10 * i,
        ratingAfter: 1010 + 10 * i,
        volatilityBefore: 200,
        volatilityAfter: 200,
      }))
    );
    await db
      .insert(schema.playerTournamentStats)
      .values({
        playerId,
        tournamentId,
        averageRatingDelta: 10,
        averageMatchCost: 1,
        averageScore: 100000,
        averagePlacement: 1,
        averageAccuracy: 0.95,
        matchesPlayed: 2,
        matchesWon: 2,
        matchesLost: 0,
        gamesPlayed: 2,
        gamesWon: 2,
        gamesLost: 0,
        teammateIds: [],
      });
  });
  afterAll(async () => {
    await remove();
    await pool.end();
  });
  const detail = () =>
    call(
      getTournament,
      { id: tournamentId },
      { context: { db, headers: new Headers() } }
    );
  it('counts unverified pool mods from this tournament alone', async () => {
    const { pooledBeatmaps } = await detail();
    expect(pooledBeatmaps[0].topMods).toEqual([
      { mods: Mods.Hidden, mod: 'HD', percentage: 100 },
    ]);
  });
  it('reports the first and last ratings within this tournament', async () => {
    const { playerTournamentStats } = await detail();
    expect(playerTournamentStats).toHaveLength(1);
    expect(playerTournamentStats[0]).toMatchObject({
      ratingBefore: 1010,
      ratingAfter: 1030,
    });
  });
});
