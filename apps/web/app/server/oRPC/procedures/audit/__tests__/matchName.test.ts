import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { call } from '@orpc/server';
import { eq } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { AuditEntityType } from '@otr/core/osu';

import {
  createTestDb,
  seedTournamentTree,
  testDatabaseUrl,
} from '../../__tests__/test-utils';
import { getAuditEntityName } from '../../auditProcedures';

const OSU_ID = 991_248_960;
const TOURNAMENT = 'Audit name lookup';
const NAME = 'Renamed match';

// The CI checks job and apps/scripts/otr test supply the disposable database.
describe.skipIf(!testDatabaseUrl)('match audit names', () => {
  const { db, pool } = createTestDb(testDatabaseUrl!);
  async function remove() {
    await db
      .delete(schema.tournaments)
      .where(eq(schema.tournaments.name, TOURNAMENT));
    await db.delete(schema.players).where(eq(schema.players.osuId, OSU_ID));
  }
  beforeAll(remove);
  afterAll(async () => {
    await remove();
    await pool.end();
  });

  it('uses the current match name and retains it after deletion', async () => {
    const [player] = await db
      .insert(schema.players)
      .values({ osuId: OSU_ID })
      .returning({ id: schema.players.id });
    const {
      matchIds: [matchId],
    } = await seedTournamentTree(db, {
      name: TOURNAMENT,
      osuIdBase: OSU_ID,
      matches: 1,
      playerId: player.id,
    });
    await db
      .update(schema.matches)
      .set({ name: NAME })
      .where(eq(schema.matches.id, matchId));
    const lookup = () =>
      call(
        getAuditEntityName,
        { entityType: AuditEntityType.Match, entityId: matchId },
        { context: { db, headers: new Headers() } }
      );

    expect((await lookup()).entityName).toBe(NAME);
    await remove();
    expect((await lookup()).entityName).toBe(NAME);
  });
});
