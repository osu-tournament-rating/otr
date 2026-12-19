import { or, sql } from 'drizzle-orm';
import { ORPCError } from '@orpc/server';
import type { z } from 'zod';

import { AuditEntityType } from '@otr/core/osu';
import { EventFeedInputSchema } from '@/lib/orpc/schema/audit';
import type { DatabaseClient } from '@/lib/db';

import {
  getParentEntityJoinInfo,
  buildAuditEventKeyExpression,
  ALL_AUDIT_TABLES,
  buildFieldChangeConditions,
  decodeEventFeedCursor,
} from './helpers';
import {
  verificationStatusCountsExpr,
  normalizedChangesJoin,
  validateFieldNames,
} from './expressions';

export type GroupedEventRow = {
  event_key: string;
  event_id: string | null;
  event_created: string;
  entity_type: number;
  action_user_id: number | null;
  created: string;
  action_types: number[];
  parent_entity_id: number | null;
  count: number;
  entry_count: number;
  verification_status_counts: string[];
  changed_fields: string[];
  sample_changes: unknown;
  sample_entity_id: number;
};

type FeedInput = z.infer<typeof EventFeedInputSchema>;
type FeedCursor = ReturnType<typeof decodeEventFeedCursor> | null;

function buildTableQueries(
  input: FeedInput,
  entityType: AuditEntityType,
  fieldsByEntityType: Map<AuditEntityType, string[]>,
  decodedCursor: FeedCursor
) {
  const {
    actionTypes,
    dateFrom,
    dateTo,
    adminUserId,
    entityId,
    showSystem,
    limit,
  } = input;
  const { fromClause, parentIdExpr } = getParentEntityJoinInfo(entityType);
  const eventKeyExpr = buildAuditEventKeyExpression(parentIdExpr);

  const conditions: ReturnType<typeof sql>[] = [];

  if (!showSystem) {
    conditions.push(sql`a.action_user_id IS NOT NULL`);
  }

  if (adminUserId !== undefined) {
    conditions.push(sql`a.action_user_id = ${adminUserId}`);
  }

  if (decodedCursor) {
    conditions.push(
      decodedCursor.eventKey !== null
        ? sql`(
          a.created < ${decodedCursor.created}::timestamptz
          OR (
            a.created = ${decodedCursor.created}::timestamptz
            AND ${eventKeyExpr} < ${decodedCursor.eventKey}
          )
        )`
        : sql`a.created < ${decodedCursor.created}::timestamptz`
    );
  }

  if (actionTypes && actionTypes.length > 0) {
    if (actionTypes.length === 1) {
      conditions.push(sql`a.action_type = ${actionTypes[0]}`);
    } else {
      conditions.push(
        sql`a.action_type IN (${sql.join(
          actionTypes.map((a) => sql`${a}`),
          sql`, `
        )})`
      );
    }
  }

  if (dateFrom) {
    conditions.push(sql`a.created >= ${dateFrom}::timestamptz`);
  }

  if (dateTo) {
    conditions.push(sql`a.created <= ${dateTo}::timestamptz`);
  }

  if (entityId !== undefined) {
    conditions.push(sql`a.reference_id_lock = ${entityId}`);
  }

  const rawFieldNames = fieldsByEntityType.get(entityType);
  const entityFieldNames = rawFieldNames
    ? validateFieldNames(rawFieldNames)
    : undefined;
  if (entityFieldNames && entityFieldNames.length > 0) {
    const fieldConditions = buildFieldChangeConditions(
      sql.raw('a.changes'),
      entityFieldNames
    );
    conditions.push(or(...fieldConditions)!);
  }

  const whereClause =
    conditions.length > 0
      ? sql`WHERE ${sql.join(conditions, sql` AND `)}`
      : sql``;
  const boundedWhereClause =
    conditions.length > 0
      ? sql`WHERE ${sql.join(conditions, sql` AND `)}
        AND a.created IN (SELECT created FROM candidate_timestamps)`
      : sql`WHERE a.created IN (SELECT created FROM candidate_timestamps)`;

  const candidateTimestampQuery = sql`
    SELECT recent.created
    FROM (
      SELECT DISTINCT a.created
      FROM ${sql.raw(fromClause)}
      ${whereClause}
      ORDER BY a.created DESC
      LIMIT ${limit + 1}
    ) recent
  `;

  const groupedQuery = sql`
    SELECT
      ${eventKeyExpr} AS event_key,
      a.event_id::text AS event_id,
      ${entityType}::int AS entity_type,
      a.action_user_id,
      a.created,
      ARRAY_AGG(DISTINCT a.action_type ORDER BY a.action_type) AS action_types,
      ${sql.raw(parentIdExpr)} AS parent_entity_id,
      COUNT(DISTINCT a.reference_id_lock)::int AS count,
      COUNT(*)::int AS entry_count,
      ${verificationStatusCountsExpr} AS verification_status_counts,
      ARRAY(
        SELECT DISTINCT field_name
        FROM unnest(array_agg(a.changes)) AS grouped_changes(change)
        CROSS JOIN LATERAL jsonb_object_keys(
          COALESCE(grouped_changes.change, '{}'::jsonb)
        ) AS fields(field_name)
        ORDER BY field_name
      ) AS changed_fields,
      (array_agg(a.changes ORDER BY a.id DESC))[1] AS sample_changes,
      (array_agg(a.reference_id_lock ORDER BY a.id DESC))[1] AS sample_entity_id
    FROM ${sql.raw(fromClause)}
    ${normalizedChangesJoin}
    ${boundedWhereClause}
    GROUP BY
      ${eventKeyExpr},
      a.event_id,
      a.action_user_id,
      a.created,
      parent_entity_id
  `;

  return { candidateTimestampQuery, groupedQuery };
}

export async function queryEventFeed(
  db: DatabaseClient,
  input: FeedInput
): Promise<GroupedEventRow[]> {
  const { cursor, limit, entityTypes, fieldsChanged } = input;
  let decodedCursor: ReturnType<typeof decodeEventFeedCursor> | null = null;
  if (cursor) {
    try {
      decodedCursor = decodeEventFeedCursor(cursor);
    } catch {
      throw new ORPCError('BAD_REQUEST', {
        message: 'Invalid audit event cursor',
      });
    }
  }

  const fieldsByEntityType = new Map<AuditEntityType, string[]>();
  if (fieldsChanged && fieldsChanged.length > 0) {
    for (const { entityType, fieldName } of fieldsChanged) {
      const existing = fieldsByEntityType.get(entityType) || [];
      fieldsByEntityType.set(entityType, [...existing, fieldName]);
    }
  }

  let tablesToQuery: { entityType: AuditEntityType }[];
  if (fieldsByEntityType.size > 0) {
    let targetTypes = Array.from(fieldsByEntityType.keys());
    if (entityTypes && entityTypes.length > 0) {
      targetTypes = targetTypes.filter((et) => entityTypes.includes(et));
    }
    tablesToQuery = targetTypes.map((entityType) => ({ entityType }));
  } else if (entityTypes && entityTypes.length > 0) {
    tablesToQuery = entityTypes.map((entityType) => ({ entityType }));
  } else {
    tablesToQuery = [...ALL_AUDIT_TABLES];
  }

  if (tablesToQuery.length === 0) {
    return [];
  }

  // Bound each table to its newest matching timestamps before the JSON aggregation.
  const tableQueryParts = tablesToQuery.map(({ entityType }) =>
    buildTableQueries(input, entityType, fieldsByEntityType, decodedCursor)
  );
  const candidateTimestampQueries = tableQueryParts.map(
    ({ candidateTimestampQuery }) => candidateTimestampQuery
  );
  const groupedQueries = tableQueryParts.map(
    ({ groupedQuery }) => groupedQuery
  );

  const cursorCondition = decodedCursor
    ? decodedCursor.eventKey !== null
      ? sql`WHERE
        created < ${decodedCursor.created}::timestamptz
        OR (
          created = ${decodedCursor.created}::timestamptz
          AND event_key < ${decodedCursor.eventKey}
        )`
      : sql`WHERE created < ${decodedCursor.created}::timestamptz`
    : sql``;

  const query = sql`
    WITH candidate_timestamps AS MATERIALIZED (
      ${sql.join(candidateTimestampQueries, sql` UNION ALL `)}
    ),
    grouped_rows AS MATERIALIZED (
      ${sql.join(groupedQueries, sql` UNION ALL `)}
    ),
    event_candidates AS (
      SELECT event_key, MAX(created) AS created
      FROM grouped_rows
      GROUP BY event_key
    ),
    paged_events AS (
      SELECT event_key, created
      FROM event_candidates
      ${cursorCondition}
      ORDER BY created DESC, event_key DESC
      LIMIT ${limit + 1}
    )
    SELECT
      grouped_rows.*,
      paged_events.created AS event_created
    FROM paged_events
    JOIN grouped_rows USING (event_key)
    ORDER BY
      paged_events.created DESC,
      paged_events.event_key DESC,
      grouped_rows.entity_type,
      grouped_rows.parent_entity_id NULLS LAST
  `;

  // The planner expects about a thousand game and score rows per candidate
  // timestamp, often far more than there are. It then hashes every score,
  // game and match to find the rows' tournaments, and its cost estimate
  // crosses the JIT threshold, which spent a second compiling. Looking each
  // row's tournament up by its key stays proportional to the rows found.
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL jit = off`);
    await tx.execute(sql`SET LOCAL enable_hashjoin = off`);
    await tx.execute(sql`SET LOCAL enable_mergejoin = off`);
    return tx.execute(query);
  });

  return result.rows as GroupedEventRow[];
}
