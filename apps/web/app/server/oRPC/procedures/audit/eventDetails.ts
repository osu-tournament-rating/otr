import { sql } from 'drizzle-orm';
import type { z } from 'zod';

import { AuditEntityType, AuditActionType } from '@otr/core/osu';
import {
  EventDetailsInputSchema,
  type AuditEntry,
} from '@/lib/orpc/schema/audit';
import type { DatabaseClient } from '@/lib/db';

import {
  getParentEntityJoinInfo,
  buildAuditEventKeyExpression,
  ALL_AUDIT_TABLES,
  buildReferencedUsers,
  resolveEntityNamesBatched,
} from './helpers';
import { resolveEntryChanges } from './entries';

type DetailsInput = z.infer<typeof EventDetailsInputSchema>;

function buildEventDetailsQuery(input: DetailsInput) {
  const {
    eventKey,
    eventId,
    actionUserId,
    created,
    entityType,
    cursor,
    limit,
  } = input;

  const tablesToQuery =
    entityType !== undefined ? [{ entityType }] : [...ALL_AUDIT_TABLES];

  const tableQueries = tablesToQuery.map(({ entityType: et }) => {
    const { fromClause, parentIdExpr } = getParentEntityJoinInfo(et);
    const eventKeyExpr = buildAuditEventKeyExpression(parentIdExpr);
    const userCondition =
      actionUserId !== null
        ? sql`a.action_user_id = ${actionUserId}`
        : sql`a.action_user_id IS NULL`;

    const conditions = eventId
      ? [sql`a.event_id = ${eventId}`, sql`a.created = ${created}::timestamptz`]
      : eventKey
        ? [
            userCondition,
            sql`a.created = ${created}::timestamptz`,
            sql`${eventKeyExpr} = ${eventKey}`,
          ]
        : [userCondition, sql`a.created = ${created}::timestamptz`];

    if (cursor !== undefined) {
      conditions.push(sql`(a.id::bigint * 4 + ${et}) < ${cursor}`);
    }

    return sql`
      SELECT
        a.id,
        ${et}::int AS entity_type,
        a.created,
        a.reference_id_lock,
        a.reference_id,
        a.action_user_id,
        a.action_type,
        a.changes,
        (a.id::bigint * 4 + ${et}) AS entry_cursor,
        u.id AS user_id,
        p.id AS player_id,
        p.osu_id,
        p.username
      FROM ${sql.raw(fromClause)}
      LEFT JOIN users u ON u.id = a.action_user_id
      LEFT JOIN players p ON p.id = u.player_id
      WHERE ${sql.join(conditions, sql` AND `)}
    `;
  });

  const query = sql`
    SELECT * FROM (
      ${sql.join(tableQueries, sql` UNION ALL `)}
    ) combined
    ORDER BY entry_cursor DESC
    LIMIT ${limit + 1}
  `;

  return query;
}

export async function getAuditEventDetails(
  db: DatabaseClient,
  input: DetailsInput
) {
  const { limit } = input;
  const query = buildEventDetailsQuery(input);
  const result = await db.execute(query);
  const rows = result.rows as {
    id: number;
    entity_type: number;
    created: string;
    reference_id_lock: number;
    reference_id: number | null;
    action_user_id: number | null;
    action_type: number;
    changes: unknown;
    entry_cursor: string;
    user_id: number | null;
    player_id: number | null;
    osu_id: string | null; // bigint returned as string by node-postgres
    username: string | null;
  }[];

  const hasMore = rows.length > limit;
  const trimmedRows = hasMore ? rows.slice(0, limit) : rows;

  const { userMap, camelizedChanges } = await resolveEntryChanges(
    db,
    trimmedRows
  );
  const entityNameMaps = await resolveEntityNamesBatched(
    db,
    trimmedRows.map((row) => ({
      entityType: row.entity_type as AuditEntityType,
      entityId: row.reference_id_lock,
    }))
  );

  const entries: AuditEntry[] = trimmedRows.map((row, i) => {
    const et = row.entity_type as AuditEntityType;
    const changes = camelizedChanges[i];

    const referencedUsers = buildReferencedUsers(changes, userMap);

    const entityNameMap = entityNameMaps.get(et);

    return {
      id: row.id,
      entityType: et,
      referenceIdLock: row.reference_id_lock,
      referenceId: row.reference_id,
      actionUserId: row.action_user_id,
      actionType: row.action_type as AuditActionType,
      changes,
      created: row.created,
      actionUser: row.user_id
        ? {
            id: row.user_id,
            playerId: row.player_id,
            osuId: row.osu_id !== null ? Number(row.osu_id) : null,
            username: row.username,
          }
        : null,
      referencedUsers,
      entityName: entityNameMap?.get(row.reference_id_lock) ?? null,
    };
  });

  const nextCursor =
    hasMore && trimmedRows.length > 0
      ? Number(trimmedRows[trimmedRows.length - 1].entry_cursor)
      : null;

  return { entries, nextCursor, hasMore };
}
