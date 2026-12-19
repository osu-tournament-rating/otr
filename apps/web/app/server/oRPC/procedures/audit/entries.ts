import { desc, eq, inArray } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { AuditEntityType, AuditActionType } from '@otr/core/osu';
import type { AuditEntry } from '@/lib/orpc/schema/audit';
import type { DatabaseClient } from '@/lib/db';

import {
  getAuditTable,
  camelizeChangesKeys,
  buildReferencedUsers,
  extractUserIdsFromChanges,
  resolveUserIds,
  type ReferencedUser,
} from './helpers';

type AuditRow = {
  id: number;
  eventId: number | null;
  created: string;
  referenceIdLock: number;
  referenceId: number | null;
  actionUserId: number | null;
  actionType: number;
  changes: unknown;
  userId: number | null;
  playerId: number | null;
  osuId: number | null;
  username: string | null;
};

export type InternalAuditEntry = AuditEntry & {
  eventId: number | null;
};

function mapAuditRow(
  row: AuditRow,
  entityType: AuditEntityType,
  userMap: Map<number, ReferencedUser>,
  changes: Record<string, unknown> | null
): InternalAuditEntry {
  const referencedUsers = buildReferencedUsers(changes, userMap);

  return {
    id: row.id,
    eventId: row.eventId,
    entityType,
    referenceIdLock: row.referenceIdLock,
    referenceId: row.referenceId,
    actionUserId: row.actionUserId,
    actionType: row.actionType as AuditActionType,
    changes,
    created: row.created,
    actionUser: row.userId
      ? {
          id: row.userId,
          playerId: row.playerId,
          osuId: row.osuId,
          username: row.username,
        }
      : null,
    referencedUsers,
  };
}

export async function queryAuditEntries(
  db: DatabaseClient,
  entityType: AuditEntityType,
  ids: number[]
): Promise<InternalAuditEntry[]> {
  // The timeline has already paged and filtered the IDs alongside admin notes.
  if (!ids.length) return [];
  const table = getAuditTable(entityType);
  const rows = await db
    .select({
      id: table.id,
      eventId: table.eventId,
      created: table.created,
      referenceIdLock: table.referenceIdLock,
      referenceId: table.referenceId,
      actionUserId: table.actionUserId,
      actionType: table.actionType,
      changes: table.changes,
      userId: schema.users.id,
      playerId: schema.players.id,
      osuId: schema.players.osuId,
      username: schema.players.username,
    })
    .from(table)
    .leftJoin(schema.users, eq(schema.users.id, table.actionUserId))
    .leftJoin(schema.players, eq(schema.players.id, schema.users.playerId))
    .where(inArray(table.id, ids))
    .orderBy(desc(table.id))
    .limit(ids.length);

  const { userMap, camelizedChanges } = await resolveEntryChanges(db, rows);
  return rows.map((row, i) =>
    mapAuditRow(row, entityType, userMap, camelizedChanges[i])
  );
}

export async function resolveEntryChanges(
  db: DatabaseClient,
  rows: { changes: unknown }[]
) {
  const allUserIds: number[] = [];
  const camelizedChanges: (Record<string, unknown> | null)[] = [];
  for (const row of rows) {
    const changes = camelizeChangesKeys(
      row.changes as Record<string, unknown> | null
    );
    camelizedChanges.push(changes);
    const ids = extractUserIdsFromChanges(
      changes as Record<
        string,
        { originalValue?: unknown; newValue?: unknown }
      > | null
    );
    allUserIds.push(...ids);
  }

  const userMap = await resolveUserIds(db, allUserIds);

  return { userMap, camelizedChanges };
}
