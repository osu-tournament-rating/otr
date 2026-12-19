import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { call } from '@orpc/server';
import { eq } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { Ruleset } from '@otr/core/osu';

import {
  createTestDb,
  testDatabaseUrl,
  playerIdOfUser,
  seedAdminUser,
  seedTournamentTree,
  removePlayers,
} from '../../__tests__/test-utils';
import { getMatch } from '../../matchesProcedures';
import { createPlaceholderBeatmap } from '../../tournaments/beatmapPlaceholders';
import { groupMatchScores } from '../scores';

it('keeps each game in placement order and counts a returning player once', () => {
  const first = { gameId: 10, playerId: 4 };
  const second = { gameId: 10, playerId: 2 };
  const returning = { gameId: 11, playerId: 2 };
  const { scoresByGameId, playerIds } = groupMatchScores([
    first,
    returning,
    second,
  ]);
  expect(scoresByGameId.get(10)).toEqual([first, second]);
  expect(scoresByGameId.get(11)).toEqual([returning]);
  expect(playerIds).toEqual(new Set([4, 2]));
});

const OSU_ID = 991_248_100;
const NAME = 'match-game-creators';

describe.skipIf(!testDatabaseUrl)('match beatmap creators', () => {
  const { pool, db } = createTestDb(testDatabaseUrl!);
  async function remove() {
    await db
      .delete(schema.tournaments)
      .where(eq(schema.tournaments.name, NAME));
    await db.delete(schema.beatmaps).where(eq(schema.beatmaps.osuId, OSU_ID));
    await db
      .delete(schema.beatmapsets)
      .where(eq(schema.beatmapsets.osuId, OSU_ID));
    await removePlayers(db, [OSU_ID]);
  }
  beforeAll(remove);
  afterAll(async () => {
    await remove();
    await pool.end();
  });

  it('includes a linked creator user ID only on the difficulty', async () => {
    const userId = await seedAdminUser(db, OSU_ID);
    const playerId = await playerIdOfUser(db, userId);
    const { matchIds, gameIds } = await seedTournamentTree(db, {
      name: NAME,
      osuIdBase: OSU_ID,
      matches: 1,
      playerId,
    });
    const [set] = await db
      .insert(schema.beatmapsets)
      .values({
        osuId: OSU_ID,
        creatorId: playerId,
        title: NAME,
        artist: NAME,
        rankedStatus: 1,
      })
      .returning({ id: schema.beatmapsets.id });
    const [beatmap] = await db
      .insert(schema.beatmaps)
      .values({
        ...createPlaceholderBeatmap(OSU_ID, Ruleset.Osu),
        beatmapsetId: set.id,
      })
      .returning({ id: schema.beatmaps.id });
    await db
      .insert(schema.joinBeatmapCreators)
      .values({ createdBeatmapsId: beatmap.id, creatorsId: playerId });
    await db
      .update(schema.games)
      .set({ beatmapId: beatmap.id })
      .where(eq(schema.games.id, gameIds[0]));

    const match = await call(
      getMatch,
      { id: matchIds[0], keyType: 'otr' },
      { context: { db, headers: new Headers() } }
    );
    const map = match.games[0].beatmap;
    expect(map?.creators).toHaveLength(1);
    expect(map?.creators[0]).toMatchObject({ id: playerId, userId });
    expect(map?.beatmapset?.creator).toMatchObject({
      id: playerId,
      userId: null,
    });
  });
});
