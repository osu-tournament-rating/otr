import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { call } from '@orpc/server';
import { eq } from 'drizzle-orm';

import { withAuditUserId } from '@otr/core/db';
import * as schema from '@otr/core/db/schema';
import { AuditEntityType, VerificationStatus } from '@otr/core/osu';

import {
  getAuditEventFeed,
  getEntityAuditTimeline,
  getEventDetails,
} from '../../auditProcedures';
import {
  createTestDb,
  testDatabaseUrl,
  seedAdminUser,
  playerIdOfUser,
  removePlayers,
  seedTournamentTree,
} from '../../__tests__/test-utils';

const NAME = 'audit-page-boundaries';
const OSU_ID = 991_248_800;

describe.skipIf(!testDatabaseUrl)('audit page boundaries', () => {
  const { db, pool } = createTestDb(testDatabaseUrl!);
  const context = { db, headers: new Headers() };
  let adminUserId: number;
  let matchId: number;
  let gameId: number;

  async function remove() {
    await db
      .delete(schema.tournaments)
      .where(eq(schema.tournaments.name, NAME));
    await removePlayers(db, [OSU_ID]);
  }
  beforeAll(async () => {
    await remove();
    adminUserId = await seedAdminUser(db, OSU_ID);
    const seeded = await seedTournamentTree(db, {
      name: NAME,
      osuIdBase: OSU_ID,
      matches: 1,
      playerId: await playerIdOfUser(db, adminUserId),
    });
    matchId = seeded.matchIds[0];
    gameId = seeded.gameIds[0];
    await db.transaction((tx) =>
      withAuditUserId(tx, adminUserId, () =>
        tx
          .update(schema.matches)
          .set({ name: 'Renamed' })
          .where(eq(schema.matches.id, matchId))
      )
    );
    await db.transaction((tx) =>
      withAuditUserId(tx, adminUserId, async () => {
        const rejected = { verificationStatus: VerificationStatus.Rejected };
        await tx
          .update(schema.matches)
          .set(rejected)
          .where(eq(schema.matches.id, matchId));
        await tx
          .update(schema.games)
          .set(rejected)
          .where(eq(schema.games.id, gameId));
      })
    );
  });
  afterAll(async () => {
    await remove();
    await pool.end();
  });

  it('keeps the entire rejection on one feed page and lists both details exactly once', async () => {
    const first = await call(
      getAuditEventFeed,
      { adminUserId, limit: 1 },
      { context }
    );
    expect(first.events).toHaveLength(1);
    const [event] = first.events;
    expect(event).toMatchObject({
      isCascade: true,
      topEntity: { entityType: AuditEntityType.Match, entityId: matchId },
      childLevel: { entityType: AuditEntityType.Game, affectedCount: 1 },
    });
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toBeString();
    const next = await call(
      getAuditEventFeed,
      { adminUserId, limit: 1, cursor: first.nextCursor! },
      { context }
    );
    expect(next.events.map((item) => item.action)).toEqual(['update']);
    expect(next.hasMore).toBe(false);
    const request = {
      eventId: event.eventId ?? undefined,
      eventKey: event.eventKey,
      actionUserId: adminUserId,
      created: event.created,
      limit: 1,
    };
    const details = await call(getEventDetails, request, { context });
    expect(details.hasMore).toBe(true);
    const rest = await call(
      getEventDetails,
      { ...request, cursor: details.nextCursor! },
      { context }
    );
    expect(rest.hasMore).toBe(false);
    expect(
      [...details.entries, ...rest.entries]
        .map((entry) => [entry.entityType, entry.referenceIdLock])
        .sort((a, b) => a[0] - b[0])
    ).toEqual([
      [AuditEntityType.Match, matchId],
      [AuditEntityType.Game, gameId],
    ]);
  });

  it('links the game timeline to the match that triggered its rejection', async () => {
    const timeline = await call(
      getEntityAuditTimeline,
      { entityType: AuditEntityType.Game, entityId: gameId },
      { context }
    );
    expect(timeline.items).toHaveLength(1);
    expect(timeline.items[0]).toMatchObject({
      type: 'audit',
      data: {
        cascadeContext: {
          topEntityType: AuditEntityType.Match,
          topEntityId: matchId,
          action: 'rejection',
        },
      },
    });
  });
});
