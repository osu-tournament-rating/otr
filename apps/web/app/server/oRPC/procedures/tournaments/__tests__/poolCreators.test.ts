import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { call } from '@orpc/server';
import { eq } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { Ruleset } from '@otr/core/osu';

import {
  createTestDb,
  testDatabaseUrl,
  seedAdminUser,
  playerIdOfUser,
  removePlayers,
  seedTournamentTree,
} from '../../__tests__/test-utils';
import { getTournament } from '../../tournamentsProcedures';
import { createPlaceholderBeatmap } from '../beatmapPlaceholders';

const OSU_ID = 991_248_500;
const NAME = 'tournament-pool-creators';

describe.skipIf(!testDatabaseUrl)('tournament pool creators', () => {
  const { db, pool } = createTestDb(testDatabaseUrl!);
  async function remove() {
    await db
      .delete(schema.tournaments)
      .where(eq(schema.tournaments.name, NAME));
    await db.delete(schema.beatmaps).where(eq(schema.beatmaps.osuId, OSU_ID));
    await removePlayers(db, [OSU_ID]);
  }
  beforeAll(remove);
  afterAll(async () => {
    await remove();
    await pool.end();
  });

  it('shows the difficulty creator without their linked user ID and keeps unplayed pools', async () => {
    const playerId = await playerIdOfUser(db, await seedAdminUser(db, OSU_ID));
    const { tournamentId } = await seedTournamentTree(db, {
      name: NAME,
      osuIdBase: OSU_ID,
      matches: 0,
      playerId,
    });
    const [map] = await db
      .insert(schema.beatmaps)
      .values(createPlaceholderBeatmap(OSU_ID, Ruleset.Osu))
      .returning({ id: schema.beatmaps.id });
    await db
      .insert(schema.joinBeatmapCreators)
      .values({ createdBeatmapsId: map.id, creatorsId: playerId });
    await db.insert(schema.joinPooledBeatmaps).values({
      pooledBeatmapsId: map.id,
      tournamentsPooledInId: tournamentId,
    });
    const detail = await call(
      getTournament,
      { id: tournamentId },
      { context: { db, headers: new Headers() } }
    );
    expect(detail.pooledBeatmaps).toHaveLength(1);
    const [beatmap] = detail.pooledBeatmaps;
    expect(beatmap.id).toBe(map.id);
    expect(beatmap.topMods).toEqual([]);
    expect(beatmap.creators).toHaveLength(1);
    expect(beatmap.creators[0].id).toBe(playerId);
    expect(beatmap.creators[0]).not.toHaveProperty('userId');
  });
});
