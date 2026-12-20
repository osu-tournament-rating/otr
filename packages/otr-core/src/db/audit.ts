import { sql, type SQL } from 'drizzle-orm';

type AuditSqlClient = {
  execute(query: SQL): Promise<unknown>;
};

export async function setAuditUserId(
  client: AuditSqlClient,
  userId: number | null
) {
  const value = userId != null ? String(userId) : '';
  await client.execute(
    sql`select set_config('otr.audit_user_id', ${value}, false)`
  );
}

export async function withAuditUserId<T>(
  client: AuditSqlClient,
  userId: number,
  operation: () => Promise<T>
): Promise<T> {
  await setAuditUserId(client, userId);

  try {
    return await operation();
  } finally {
    await setAuditUserId(client, null);
  }
}

/**
 * The admin form owns one object. Verification cascades, ruleset alignment
 * and checks run on behalf of a user must not become field corrections.
 * Use only inside the mutation's transaction.
 */
export async function withAdminEdit<T>(
  tx: AuditSqlClient,
  userId: number,
  table: 'tournaments' | 'matches' | 'games' | 'game_scores',
  id: number,
  operation: () => Promise<T>
): Promise<T> {
  const target = `${table}:${id}`;
  await tx.execute(sql`select set_config('otr.audit_user_id', ${String(userId)}, true),
     set_config('otr.admin_edit', ${target}, true)`);
  // A failed statement aborts the transaction. Let rollback reset the local
  // settings instead of masking the original error with another statement.
  const result = await operation();
  await tx.execute(
    sql`select set_config('otr.audit_user_id', '', true),set_config('otr.admin_edit','',true),set_config('otr.restore_fields','',true)`
  );
  return result;
}
