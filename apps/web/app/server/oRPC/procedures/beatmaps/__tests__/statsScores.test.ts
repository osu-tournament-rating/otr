import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { call } from '@orpc/server';
import { eq, inArray, like } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { Mods, Ruleset, VerificationStatus } from '@otr/core/osu';

import {
  createTestDb,
  seedTournamentTree,
  testDatabaseUrl,
} from '../../__tests__/test-utils';
import { getBeatmapStats } from '../../beatmapProcedures';
import { createPlaceholderBeatmap } from '../../tournaments/beatmapPlaceholders';

const NAME = 'stats-score-populations-';
const OSU_ID = 991_235_000;

describe.skipIf(!testDatabaseUrl)('beatmap score populations', () => {
  const { db, pool } = createTestDb(testDatabaseUrl!);

  async function remove() {
    await db
      .delete(schema.tournaments)
      .where(like(schema.tournaments.name, NAME + '%'));
    await db.delete(schema.players).where(eq(schema.players.osuId, OSU_ID));
    await db.delete(schema.beatmaps).where(eq(schema.beatmaps.osuId, OSU_ID));
  }

  beforeAll(remove);
  afterAll(async () => {
    await remove();
    await pool.end();
  });

  it('separates usage credit, verified scores and charted mods', async () => {
    const [player] = await db
      .insert(schema.players)
      .values({ osuId: OSU_ID })
      .returning({ id: schema.players.id });
    const [beatmap] = await db
      .insert(schema.beatmaps)
      .values(createPlaceholderBeatmap(OSU_ID, Ruleset.Osu))
      .returning({ id: schema.beatmaps.id });

    // One score per game. Games 1–7 count. Game 8 has a pending match,
    // game 9 is pending itself, and game 10 has no beatmap.
    const verified = await seedTournamentTree(db, {
      name: NAME + 'verified',
      osuIdBase: OSU_ID + 10,
      matches: 10,
      playerId: player.id,
    });
    const pending = await seedTournamentTree(db, {
      name: NAME + 'pending',
      osuIdBase: OSU_ID + 20,
      matches: 2,
      playerId: player.id,
    });
    const status = { verificationStatus: VerificationStatus.Verified };
    await db
      .update(schema.tournaments)
      .set(status)
      .where(eq(schema.tournaments.id, verified.tournamentId));
    // Leave only one level pending on each branch so a missing check
    // cannot hide behind the verification status of a different row.
    await db
      .update(schema.matches)
      .set(status)
      .where(
        inArray(schema.matches.id, [
          ...verified.matchIds.filter((_, index) => index !== 7),
          pending.matchIds[0],
        ])
      );
    await db
      .update(schema.games)
      .set(status)
      .where(
        inArray(schema.games.id, [
          ...verified.gameIds.filter((_, index) => index !== 8),
          pending.gameIds[0],
        ])
      );
    await db
      .update(schema.games)
      .set({ beatmapId: beatmap.id })
      .where(
        inArray(schema.games.id, [
          ...verified.gameIds.slice(0, 9),
          ...pending.gameIds,
        ])
      );
    await db
      .update(schema.gameScores)
      .set(status)
      .where(
        inArray(schema.gameScores.id, [
          ...verified.scoreIds,
          pending.scoreIds[0],
        ])
      );

    // Four DT scores and one NC+NF merge at the five-score display threshold.
    await db
      .update(schema.gameScores)
      .set({ mods: Mods.DoubleTime })
      .where(inArray(schema.gameScores.id, verified.scoreIds.slice(0, 4)));
    await db
      .update(schema.gameScores)
      .set({ mods: Mods.Nightcore | Mods.NoFail })
      .where(eq(schema.gameScores.id, verified.scoreIds[4]));
    await db
      .update(schema.gameScores)
      .set({ mods: Mods.Easy })
      .where(eq(schema.gameScores.id, verified.scoreIds[5]));
    await db
      .update(schema.gameScores)
      .set({ verificationStatus: VerificationStatus.Rejected })
      .where(eq(schema.gameScores.id, verified.scoreIds[6]));

    const stats = await call(
      getBeatmapStats,
      { id: OSU_ID, keyType: 'osu' },
      { context: { db, headers: new Headers() } }
    );
    // The pending tournament gets usage credit for both games.
    expect(stats.summary.totalPlayedGameCount).toBe(9);
    expect(stats.summary.totalGameCount).toBe(7);
    expect(stats.performance.scoreCount).toBe(6);
    expect(stats.scoreSample.totalScoreCount).toBe(6);
    expect(stats.scoreSample.points.map((point) => point.mods)).toContain(
      Mods.Easy
    );
    expect(stats.chartedScoreCount).toBe(5);
    expect(stats.scoreDistribution).toHaveLength(1);
    expect(stats.scoreDistribution[0]).toMatchObject({
      mods: Mods.DoubleTime,
      scoreCount: 5,
    });
  });
});
