import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { call } from '@orpc/server';
import { eq, like, inArray } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { Ruleset, ScoringType, VerificationStatus, Mods } from '@otr/core/osu';

import { getPlayerBeatmaps, getPlayerStats } from '../playerProcedures';
import { createPlaceholderBeatmap } from '../tournaments/beatmapPlaceholders';
import {
  createTestDb,
  testDatabaseUrl,
  seedTournamentTree,
} from './test-utils';

const OSU_ID = 991_248_700;
const NAME = 'profile-creator-maps-';

describe.skipIf(!testDatabaseUrl)('player beatmap pages', () => {
  const { pool, db } = createTestDb(testDatabaseUrl!);
  async function remove() {
    await db
      .delete(schema.tournaments)
      .where(like(schema.tournaments.name, NAME + '%'));
    await db
      .delete(schema.beatmaps)
      .where(like(schema.beatmaps.diffName, NAME + '%'));
    await db
      .delete(schema.beatmapsets)
      .where(eq(schema.beatmapsets.osuId, OSU_ID));
    await db
      .delete(schema.players)
      .where(inArray(schema.players.osuId, [OSU_ID, OSU_ID + 20]));
  }
  beforeAll(remove);
  afterAll(async () => {
    await remove();
    await pool.end();
  });

  it('counts and pages maps by tournament ruleset, even when the beatmap is a convert', async () => {
    const [creator] = await db
      .insert(schema.players)
      .values({ osuId: OSU_ID })
      .returning({ id: schema.players.id });
    const [set] = await db
      .insert(schema.beatmapsets)
      .values({ artist: NAME, title: NAME, osuId: OSU_ID, rankedStatus: 1 })
      .returning({ id: schema.beatmapsets.id });
    const maps = await db
      .insert(schema.beatmaps)
      .values(
        [0, 1, 2].map((i) => ({
          ...createPlaceholderBeatmap(OSU_ID + i, Ruleset.Osu),
          diffName: NAME + i,
          beatmapsetId: set.id,
        }))
      )
      .returning({ id: schema.beatmaps.id, osuId: schema.beatmaps.osuId });
    await db.insert(schema.joinBeatmapCreators).values(
      maps.map((map) => ({
        createdBeatmapsId: map.id,
        creatorsId: creator.id,
      }))
    );
    const [osu, taiko, pending] = await db
      .insert(schema.tournaments)
      .values(
        [Ruleset.Osu, Ruleset.Taiko, Ruleset.Taiko].map((ruleset, index) => ({
          name: NAME + index,
          verificationStatus:
            index === 2 ? VerificationStatus.None : VerificationStatus.Verified,
          ruleset,
          abbreviation: 'PCB',
          forumUrl: 'https://osu.ppy.sh/community/forums/topics/991248700',
          rankRangeLowerBound: 1,
          lobbySize: 1,
        }))
      )
      .returning({ id: schema.tournaments.id });
    // Only the two lower IDs are pooled in taiko. Ties sort by descending osu! ID.
    await db.insert(schema.joinPooledBeatmaps).values(
      maps.map((map) => ({
        pooledBeatmapsId: map.id,
        tournamentsPooledInId: map.osuId === OSU_ID + 2 ? osu.id : taiko.id,
      }))
    );

    // Each taiko map has one qualifying play. Each other game misses
    // exactly one requirement (verified tournament, match, game or ruleset).
    const verified = VerificationStatus.Verified;
    const games = [
      [taiko.id, verified, verified, OSU_ID],
      [taiko.id, verified, verified, OSU_ID + 1],
      [pending.id, verified, verified, OSU_ID],
      [taiko.id, VerificationStatus.None, verified, OSU_ID],
      [taiko.id, verified, VerificationStatus.Rejected, OSU_ID],
      [osu.id, verified, verified, OSU_ID],
    ];
    for (const [
      index,
      [tournamentId, matchStatus, gameStatus, mapOsuId],
    ] of games.entries()) {
      const osuId = OSU_ID + index;
      const [match] = await db
        .insert(schema.matches)
        .values({ osuId, tournamentId, verificationStatus: matchStatus })
        .returning({ id: schema.matches.id });
      await db.insert(schema.games).values({
        osuId,
        matchId: match.id,
        beatmapId: maps.find((map) => map.osuId === mapOsuId)!.id,
        verificationStatus: gameStatus,
        ruleset: Ruleset.Osu,
        scoringType: ScoringType.ScoreV2,
        teamType: 0,
        mods: 0,
      });
    }

    const page = await call(
      getPlayerBeatmaps,
      {
        id: creator.id,
        keyType: 'otr',
        ruleset: Ruleset.Taiko,
        limit: 1,
        offset: 1,
      },
      { context: { db, headers: new Headers() } }
    );
    expect(page.totalCount).toBe(2);
    expect(page.beatmaps.map((map) => map.osuId)).toEqual([OSU_ID]);
    expect(page.beatmaps[0]).toMatchObject({
      tournamentCount: 1,
      gameCount: 1,
    });
  });

  it('limits mod averages to verified ScoreV2 scores in the requested game date range', async () => {
    const [player] = await db
      .insert(schema.players)
      .values({ osuId: OSU_ID + 20 })
      .returning({ id: schema.players.id });
    const seed = await seedTournamentTree(db, {
      name: NAME + 'mods',
      osuIdBase: OSU_ID + 20,
      matches: 5,
      playerId: player.id,
    });
    // One qualifying score at each UTC boundary, plus a rejected score, a ScoreV1 game and a later game.
    const times = [
      '2026-02-01T00:00:00Z',
      '2026-02-01T23:59:59Z',
      '2026-02-01T12:00:00Z',
      '2026-02-01T13:00:00Z',
      '2026-02-02T00:00:00Z',
    ];
    for (const [i, startTime] of times.entries()) {
      await db
        .update(schema.games)
        .set({
          startTime,
          scoringType: i === 3 ? ScoringType.Score : ScoringType.ScoreV2,
        })
        .where(eq(schema.games.id, seed.gameIds[i]));
      await db
        .update(schema.gameScores)
        .set({
          rawScore: 100000 * (i + 1),
          mods: Mods.Hidden,
          verificationStatus:
            i === 2 ? VerificationStatus.Rejected : VerificationStatus.Verified,
        })
        .where(eq(schema.gameScores.id, seed.scoreIds[i]));
    }
    const stats = await call(
      getPlayerStats,
      {
        id: player.id,
        keyType: 'otr',
        ruleset: Ruleset.Osu,
        dateMin: '2026-02-01',
        dateMax: '2026-02-01',
      },
      { context: { db, headers: new Headers() } }
    );
    expect(stats.modStats).toEqual([
      { mods: Mods.Hidden, count: 2, averageScore: 150000 },
    ]);
  });
});
