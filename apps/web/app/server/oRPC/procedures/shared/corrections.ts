import { ORPCError } from '@orpc/server';
import { sql } from 'drizzle-orm';
import * as schema from '@otr/core/db/schema';
import type { DatabaseClient } from '@/lib/db';
import type { CorrectionKey, CorrectableObject } from '@/lib/orpc/schema/match';
import { VerificationStatus } from '@otr/core/osu';

type Tx = Parameters<Parameters<DatabaseClient['transaction']>[0]>[0];

const tables = {
  matches: [
    schema.matches,
    schema.matchModifications,
    schema.matchSources,
    schema.matchAudits,
  ],
  games: [
    schema.games,
    schema.gameModifications,
    schema.gameSources,
    schema.gameAudits,
  ],
  game_scores: [
    schema.gameScores,
    schema.gameScoreModifications,
    schema.gameScoreSources,
    schema.gameScoreAudits,
  ],
} as const;

export async function readCorrections(
  db: Pick<DatabaseClient, 'execute'>,
  kind: CorrectableObject,
  id: number
) {
  const [table, edits, sources, audits] = tables[kind];
  // A legacy difference has no setter. An edit before a fetch has no source.
  const result = await db.execute<CorrectionKey>(sql`
    SELECT field, e.audit_id AS "auditId",s.audit_id AS "sourceId",
      (a.changes->field->'newSource')::text AS source,
      jsonb_build_object('value',to_jsonb(o)->field,
       'settings',CASE WHEN field='mods' THEN to_jsonb(o)->'lazer_mods' END)::text AS current
    FROM (SELECT * FROM ${edits} WHERE object_id=${id}) e
    FULL JOIN (SELECT * FROM ${sources} WHERE object_id=${id}) s USING(object_id,field)
    JOIN ${table} o ON o.id=coalesce(s.object_id,e.object_id)
    LEFT JOIN ${audits} a ON a.id=s.audit_id
    WHERE o.id=${id} AND field NOT IN ('roster_resolution','placement','rejection_reason','score_override')
    ORDER BY field`);
  return result.rows;
}

export async function clearCorrections(
  tx: Tx,
  kind: CorrectableObject,
  input: {
    id: number;
    clearModifications?: CorrectionKey[];
    verificationStatus?: number;
  }
) {
  const clear = input.clearModifications;
  if (!clear?.length) return;
  const locked = await tx.execute<{ verification_status: number }>(sql`
    SELECT verification_status FROM ${tables[kind][0]} WHERE id=${input.id} FOR UPDATE`);
  const current = await readCorrections(tx, kind, input.id);
  for (const item of clear) {
    const field = item.field.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase()
    );
    if (Reflect.get(input, field) !== undefined)
      throw new ORPCError('BAD_REQUEST', {
        message: 'Save or restore a field in separate edits.',
      });
    const row = current.find((c) => c.field === item.field);
    if (
      !row?.source ||
      row.auditId !== item.auditId ||
      row.sourceId !== item.sourceId ||
      row.source !== item.source ||
      row.current !== item.current
    )
      throw new ORPCError('CONFLICT', {
        message:
          'The correction or source changed. Reopen the editor and try again.',
      });
    if (
      kind === 'matches' &&
      item.field === 'start_time' &&
      (input.verificationStatus ?? locked.rows[0]?.verification_status) ===
        VerificationStatus.Verified &&
      JSON.parse(row.source).value == null
    )
      throw new ORPCError('BAD_REQUEST', {
        message: 'A verified match must have a start time.',
      });
  }
  // Only field names cross into the trigger. It restores values from the
  // source audit under lock, never from the browser.
  await tx.execute(
    sql`SELECT set_config('otr.restore_fields',${JSON.stringify(clear.map((c) => c.field))},true)`
  );
}
