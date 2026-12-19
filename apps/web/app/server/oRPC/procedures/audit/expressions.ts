import { sql } from 'drizzle-orm';

const SAFE_FIELD_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export function validateFieldNames(fieldNames: string[]): string[] {
  return fieldNames.filter((name) => SAFE_FIELD_NAME_RE.test(name));
}

/** Distinct verification status per entity as `status:count` pairs; `unchanged` and `null` lose to a real status. */
export const verificationStatusCountsExpr = sql`
  ARRAY(
    SELECT entity_statuses.status || ':' || COUNT(*)::text
    FROM (
      -- Both array_agg calls share ORDER BY a.id so unnest pairs status with entity.
      SELECT DISTINCT ON (grouped_statuses.entity_id)
        grouped_statuses.status
      FROM unnest(
        array_agg(
          CASE
            WHEN normalized_changes.verification_status_change IS NULL THEN
              'unchanged'
            ELSE
              COALESCE(
                normalized_changes.verification_status_change ->> 'newValue',
                normalized_changes.verification_status_change ->> 'NewValue',
                normalized_changes.verification_status_change ->> 'new_value',
                'null'
              )
          END
          ORDER BY a.id
        ),
        array_agg(a.reference_id_lock ORDER BY a.id)
      ) WITH ORDINALITY AS grouped_statuses(status, entity_id, position)
      ORDER BY
        grouped_statuses.entity_id,
        grouped_statuses.status IN ('unchanged', 'null'),
        grouped_statuses.position DESC
    ) entity_statuses
    GROUP BY entity_statuses.status
    ORDER BY entity_statuses.status
  )`;

export const normalizedChangesJoin = sql`
  CROSS JOIN LATERAL (
    SELECT COALESCE(
      a.changes -> 'verification_status',
      a.changes -> 'verificationStatus',
      a.changes -> 'VerificationStatus'
    ) AS verification_status_change
  ) normalized_changes`;
