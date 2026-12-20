import { ORPCError } from '@orpc/server';
import { and, eq, sql } from 'drizzle-orm';
import { AuditActionType } from '@otr/core/osu';
import * as schema from '@otr/core/db/schema';
import type { DatabaseClient } from '@/lib/db';
import type { RefetchExclusion } from '@/lib/orpc/schema/match';

type Tx = Parameters<Parameters<DatabaseClient['transaction']>[0]>[0];

// A merge redirect is never an option to restore. For legacy matches wait
// until the first comparison has identified the full set of missing plays.
export async function readExclusions(
  db: Pick<DatabaseClient, 'execute'>,
  id: number
) {
  const result = await db.execute<RefetchExclusion>(sql`
    SELECT osu_id::float8 AS "osuGameId",player_id AS "playerId",audit_id AS "auditId"
    FROM (
      SELECT match_id,osu_id,NULL::integer AS player_id,audit_id FROM removed_games WHERE destination_game_id IS NULL AND match_id=${id}
      UNION ALL
      SELECT match_id,osu_game_id,player_id,audit_id FROM removed_scores WHERE match_id=${id}
      UNION ALL
      SELECT match_id,g.value::bigint,NULL,NULL FROM legacy_refetches l,
        jsonb_array_elements_text(l.pending->'games') g WHERE l.match_id=${id}
      UNION ALL
      SELECT match_id,(s->>'osuGameId')::bigint,(s->>'playerId')::integer,NULL FROM legacy_refetches l,
        jsonb_array_elements(l.pending->'scores') s WHERE l.match_id=${id}
    ) plays
    WHERE NOT EXISTS (SELECT FROM legacy_refetches WHERE match_id=${id} AND pending IS NULL)
    ORDER BY osu_id,player_id NULLS FIRST`);
  return result.rows;
}

export async function restorePlays(
  tx: Tx,
  id: number,
  adminId: number,
  requested: RefetchExclusion[]
) {
  await tx.execute(sql`SELECT id FROM matches WHERE id=${id} FOR UPDATE`);
  const choices = await readExclusions(tx, id);
  const restored: RefetchExclusion[] = [];
  for (const { osuGameId, playerId, auditId } of requested) {
    const index = choices.findIndex(
      (c) =>
        c.osuGameId === osuGameId &&
        c.playerId === playerId &&
        c.auditId === auditId
    );
    if (index < 0)
      throw new ORPCError('CONFLICT', {
        message: 'The excluded plays changed. Reopen the match and try again.',
      });
    restored.push(...choices.splice(index, 1));
    if (auditId == null) continue;
    const table =
      playerId === null ? schema.removedGames : schema.removedScores;
    const deleted = await tx
      .delete(table)
      .where(and(eq(table.matchId, id), eq(table.auditId, auditId)))
      .returning({ id: table.auditId });
    if (deleted.length !== 1)
      throw new ORPCError('CONFLICT', {
        message: 'The deletion changed. Reopen the match and try again.',
      });
  }
  if (restored.some((s) => s.auditId === null)) {
    const pending = choices.filter((s) => s.auditId === null);
    await tx
      .update(schema.legacyRefetches)
      .set({
        pending: {
          games: pending
            .filter((s) => s.playerId === null)
            .map((s) => s.osuGameId),
          scores: pending.flatMap((s) =>
            s.playerId === null
              ? []
              : [{ osuGameId: s.osuGameId, playerId: s.playerId }]
          ),
        },
      })
      .where(eq(schema.legacyRefetches.matchId, id));
  }
  // Record the released exclusions now. The later fetch has its own event
  // and can only create plays still present in the remote lobby.
  await tx.insert(schema.matchAudits).values({
    referenceId: id,
    referenceIdLock: id,
    actionUserId: adminId,
    eventId: sql`public.resolve_audit_event_id(${adminId})`,
    actionType: AuditActionType.Updated,
    changes: { excluded_plays: { originalValue: restored, newValue: null } },
  });
}
