import { sql } from 'drizzle-orm';

import { AuditEntityType, AuditActionType } from '@otr/core/osu';
import type {
  AuditEventActionCount,
  CascadeContext,
} from '@/lib/orpc/schema/audit';
import type { DatabaseClient } from '@/lib/db';
import { classifyAction } from '@/lib/audit-actions';

import {
  getParentEntityJoinInfo,
  ALL_AUDIT_TABLES,
  camelizeChangesKeys,
  getImmediateChildType,
  buildChildSummary,
  buildOutcomeBreakdown,
  countChildLevels,
  resolveEntityNamesBatched,
  type BreakdownRow,
} from './helpers';
import {
  verificationStatusCountsExpr,
  normalizedChangesJoin,
} from './expressions';
import type { InternalAuditEntry } from './entries';

type CascadeSiblingRow = {
  entity_type: number;
  cnt: number;
  sample_id: number;
  sample_changes: unknown;
  action_types: number[];
  verification_status_counts: string[];
};

function toBreakdownRow(row: CascadeSiblingRow): BreakdownRow {
  return {
    actionTypes: row.action_types as AuditActionType[],
    entryCount: row.cnt,
    verificationStatusCounts: row.verification_status_counts ?? [],
  };
}

type CascadeEvent = Pick<
  InternalAuditEntry,
  'eventId' | 'actionUserId' | 'actionType' | 'created'
>;

export function cascadeKey(entry: CascadeEvent) {
  return entry.eventId !== null
    ? `event:${entry.eventId}`
    : `legacy:${entry.actionUserId}:${entry.created}:${entry.actionType}`;
}

async function getSiblingRows(
  db: DatabaseClient,
  parentTournamentId: number,
  { eventId, actionUserId, actionType, created }: CascadeEvent
) {
  const siblingQueries = ALL_AUDIT_TABLES.map(({ entityType: et }) => {
    const info = getParentEntityJoinInfo(et);
    const userCondition =
      actionUserId !== null
        ? sql`a.action_user_id = ${actionUserId}`
        : sql`a.action_user_id IS NULL`;
    const eventIdentityCondition =
      eventId !== null
        ? sql`a.event_id = ${eventId}
          AND a.created = ${created}::timestamptz`
        : sql`${userCondition}
          AND a.created = ${created}::timestamptz
          AND a.action_type = ${actionType}`;
    return sql`
      SELECT
        ${et}::int AS entity_type,
        COUNT(DISTINCT a.reference_id_lock)::int AS cnt,
        (array_agg(a.reference_id_lock ORDER BY a.id DESC))[1] AS sample_id,
        (array_agg(a.changes ORDER BY a.id DESC))[1] AS sample_changes,
        ARRAY_AGG(DISTINCT a.action_type ORDER BY a.action_type) AS action_types,
        ${verificationStatusCountsExpr} AS verification_status_counts
      FROM ${sql.raw(info.fromClause)}
      ${normalizedChangesJoin}
      WHERE ${eventIdentityCondition}
        AND ${sql.raw(info.parentIdExpr)} = ${parentTournamentId}
      GROUP BY entity_type
    `;
  });

  const result = await db.execute(
    sql`${sql.join(siblingQueries, sql` UNION ALL `)}`
  );
  return result.rows as CascadeSiblingRow[];
}

type CascadeInfo = {
  key: string;
  eventId: number | null;
  actionUserId: number | null;
  created: string;
  topEntityType: AuditEntityType;
  topEntityId: number;
  action: ReturnType<typeof classifyAction>;
  childType: AuditEntityType | null;
  childAffectedCount: number;
  descendantCounts: {
    entityType: AuditEntityType;
    count: number;
    actionBreakdown: AuditEventActionCount[] | null;
  }[];
};

export function summarizeCascade(
  key: string,
  { eventId, actionUserId, actionType, created }: CascadeEvent,
  parentTournamentId: number,
  siblingRows: CascadeSiblingRow[]
): CascadeInfo | null {
  if (siblingRows.length <= 1) return null;
  siblingRows = [...siblingRows].sort((a, b) => a.entity_type - b.entity_type);
  const topRow = siblingRows[0]!;
  const topRowType = topRow.entity_type as AuditEntityType;
  const topChanges = camelizeChangesKeys(
    topRow.sample_changes as Record<string, unknown> | null
  );
  const action = classifyAction(actionType, topChanges);

  const spansTopLevel = topRow.cnt > 1;
  const topEntityType = spansTopLevel ? AuditEntityType.Tournament : topRowType;
  const topEntityId = spansTopLevel ? parentTournamentId : topRow.sample_id;

  const descendantCounts = siblingRows
    .filter((row) => row.entity_type > topEntityType && row.cnt > 0)
    .map((row) => ({
      entityType: row.entity_type as AuditEntityType,
      count: row.cnt,
      actionBreakdown: buildOutcomeBreakdown([toBreakdownRow(row)], action),
    }));

  const childType = getImmediateChildType(topEntityType);
  const childAffectedCount =
    descendantCounts.find((d) => d.entityType === childType)?.count ?? 0;

  return {
    key,
    eventId,
    actionUserId,
    created,
    topEntityType,
    topEntityId,
    action,
    childType,
    childAffectedCount,
    descendantCounts,
  };
}

export async function getCascadeContexts(
  db: DatabaseClient,
  entityType: AuditEntityType,
  entityId: number,
  entries: InternalAuditEntry[]
) {
  const cascadePairs = new Map<string, CascadeEvent>();
  for (const entry of entries) {
    const changes = entry.changes;
    if (!changes?.verificationStatus && !changes?.verification_status) continue;
    const key = cascadeKey(entry);
    if (!cascadePairs.has(key)) cascadePairs.set(key, entry);
  }
  const cascadeContextMap = new Map<string, CascadeContext>();
  if (!cascadePairs.size) return cascadeContextMap;
  const { fromClause, parentIdExpr } = getParentEntityJoinInfo(entityType);

  const parentResult = await db.execute(sql`
    SELECT ${sql.raw(parentIdExpr)} AS parent_id
    FROM ${sql.raw(fromClause)}
    WHERE a.reference_id_lock = ${entityId}
    LIMIT 1
  `);
  const parentTournamentId =
    (parentResult.rows[0] as { parent_id: number | null } | undefined)
      ?.parent_id ?? null;

  if (parentTournamentId === null) return cascadeContextMap;

  const cascades = await Promise.all(
    [...cascadePairs].map(async ([key, event]) => {
      const rows = await getSiblingRows(db, parentTournamentId, event);
      return summarizeCascade(key, event, parentTournamentId, rows);
    })
  );
  const cascadeInfos = cascades.filter((info) => info !== null);
  const childTotal = await countChildLevels(
    db,
    cascadeInfos.flatMap((info) =>
      info.descendantCounts.map((descendant) => ({
        parentType: info.topEntityType,
        parentId: info.topEntityId,
        childType: descendant.entityType,
      }))
    )
  );

  const entityNameMaps = await resolveEntityNamesBatched(
    db,
    cascadeInfos.map((info) => ({
      entityType: info.topEntityType,
      entityId: info.topEntityId,
    }))
  );

  for (const info of cascadeInfos) {
    const topEntityName =
      entityNameMaps.get(info.topEntityType)?.get(info.topEntityId) ?? null;
    const totalChildCount =
      info.childType !== null
        ? childTotal(info.topEntityType, info.topEntityId, info.childType)
        : null;

    const childSummary =
      info.childType !== null && info.childAffectedCount > 0
        ? buildChildSummary(
            info.childType,
            info.childAffectedCount,
            totalChildCount
          )
        : null;

    cascadeContextMap.set(info.key, {
      topEntityType: info.topEntityType,
      topEntityId: info.topEntityId,
      topEntityName,
      action: info.action,
      childSummary,
      descendants: info.descendantCounts.map(
        ({ entityType, count, actionBreakdown }) => ({
          entityType,
          affectedCount: count,
          totalCount: childTotal(
            info.topEntityType,
            info.topEntityId,
            entityType
          ),
          actionBreakdown,
        })
      ),
      eventId: info.eventId,
      actionUserId: info.actionUserId,
      created: info.created,
    });
  }

  return cascadeContextMap;
}
