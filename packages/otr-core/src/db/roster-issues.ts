import { and, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as relations from './relations';
import * as schema from './schema';

type Writer = Pick<
  NodePgDatabase<typeof schema & typeof relations>,
  'insert' | 'delete'
>;

/** Update the queue under the tournament and match locks. A merge or a
 * cleared decision still requires explicit confirmation from an admin. */
export async function syncAutomaticRosterIssues(
  tx: Writer,
  matchIds: number[],
  unresolved: number[]
) {
  const held = new Set(unresolved);
  const settled = matchIds.filter((id) => !held.has(id));
  if (settled.length)
    await tx
      .delete(schema.matchRosterIssues)
      .where(
        and(
          inArray(schema.matchRosterIssues.matchId, settled),
          inArray(schema.matchRosterIssues.reason, [
            'statistics',
            'restoration',
          ])
        )
      );
  if (held.size)
    await tx
      .insert(schema.matchRosterIssues)
      .values([...held].map((matchId) => ({ matchId, reason: 'statistics' })))
      .onConflictDoNothing();
}
