import { eq, sql, inArray } from 'drizzle-orm';
import type { z } from 'zod';

import * as schema from '@otr/core/db/schema';
import { AuditEntityType } from '@otr/core/osu';
import {
  EntityAuditInputSchema,
  type AuditAdminNote,
  type EntityTimelineItem,
  type EntityTimelineEvent,
} from '@/lib/orpc/schema/audit';
import type { DatabaseClient } from '@/lib/db';

import { adminNoteTargets } from '../shared/adminNotes';
import {
  getTableNameString,
  getUnauditedSubmission,
  mergeTimelineItems,
} from './helpers';
import { queryAuditEntries } from './entries';
import { cascadeKey, getCascadeContexts } from './cascades';

type AdminNoteRow = {
  id: number;
  note: string;
  created: string;
  updated: string | null;
  userId: number | null;
  playerId: number | null;
  osuId: number | null;
  username: string | null;
};

function mapAdminNoteRow(row: AdminNoteRow): AuditAdminNote {
  return {
    id: row.id,
    note: row.note,
    created: row.created,
    updated: row.updated,
    adminUser: row.userId
      ? {
          id: row.userId,
          playerId: row.playerId,
          osuId: row.osuId,
          username: row.username,
        }
      : null,
  };
}

export async function getTimeline(
  db: DatabaseClient,
  input: z.infer<typeof EntityAuditInputSchema>
) {
  const { entityType, entityId, showSystem } = input;
  const DEFAULT_PAGE_SIZE = 50;
  const MAX_PAGE_SIZE = 100;

  const page = Math.max(input.page ?? 1, 1);
  const pageSize = Math.max(
    1,
    Math.min(input.pageSize ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE)
  );

  const auditTableName = getTableNameString(entityType);
  const notesTable = adminNoteTargets[entityType].notes;

  // System rows carry no action user; they are noise unless explicitly requested.
  const auditScope = showSystem
    ? sql`reference_id_lock = ${entityId}`
    : sql`reference_id_lock = ${entityId} AND action_user_id IS NOT NULL`;

  const countResult = await db.execute(sql`
    SELECT
      (SELECT COUNT(*)::int FROM ${sql.raw(auditTableName)} WHERE ${auditScope}) AS audit_count,
      (SELECT COUNT(*)::int FROM ${notesTable} WHERE reference_id = ${entityId}) AS note_count
  `);
  const { audit_count: auditCount, note_count: noteCount } = countResult
    .rows[0] as { audit_count: number; note_count: number };

  const total = auditCount + noteCount;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(page, pages);
  const offset = Math.max(0, (currentPage - 1) * pageSize);

  const pageItemResult = await db.execute(sql`
    SELECT item_id, item_type FROM (
      SELECT id AS item_id, 'audit'::text AS item_type, created
      FROM ${sql.raw(auditTableName)}
      WHERE ${auditScope}
      UNION ALL
      SELECT id AS item_id, 'note'::text AS item_type, created
      FROM ${notesTable}
      WHERE reference_id = ${entityId}
    ) merged
    ORDER BY created DESC
    LIMIT ${pageSize} OFFSET ${offset}
  `);
  const pageItemRows = pageItemResult.rows as {
    item_id: number;
    item_type: string;
  }[];
  const auditIds = pageItemRows
    .filter((r) => r.item_type === 'audit')
    .map((r) => r.item_id);
  const noteIds = pageItemRows
    .filter((r) => r.item_type === 'note')
    .map((r) => r.item_id);

  const [entries, noteRows, unauditedSubmission] = await Promise.all([
    queryAuditEntries(db, entityType, auditIds),
    noteIds.length > 0
      ? db
          .select({
            id: notesTable.id,
            note: notesTable.note,
            created: notesTable.created,
            updated: notesTable.updated,
            userId: schema.users.id,
            playerId: schema.players.id,
            osuId: schema.players.osuId,
            username: schema.players.username,
          })
          .from(notesTable)
          .leftJoin(schema.users, eq(schema.users.id, notesTable.adminUserId))
          .leftJoin(
            schema.players,
            eq(schema.players.id, schema.users.playerId)
          )
          .where(inArray(notesTable.id, noteIds))
      : Promise.resolve([] as AdminNoteRow[]),
    entityType === AuditEntityType.Tournament
      ? getUnauditedSubmission(db, entityId)
      : Promise.resolve(null),
  ]);

  const cascadeContextMap = await getCascadeContexts(
    db,
    entityType,
    entityId,
    entries
  );
  const auditItems: EntityTimelineItem[] = entries.map((entry) => {
    const ctx = cascadeContextMap.get(cascadeKey(entry)) ?? null;
    const { eventId: _eventId, ...publicEntry } = entry;

    return {
      type: 'audit' as const,
      data: {
        entry: publicEntry,
        cascadeContext: ctx,
      } satisfies EntityTimelineEvent,
    };
  });

  const noteItems: EntityTimelineItem[] = (noteRows as AdminNoteRow[]).map(
    (row) => ({
      type: 'note' as const,
      data: mapAdminNoteRow(row),
    })
  );

  const items = mergeTimelineItems(auditItems, noteItems);

  return {
    page: currentPage,
    pageSize,
    pages,
    total,
    items,
    unauditedSubmission,
  };
}
