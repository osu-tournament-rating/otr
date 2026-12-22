import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { MatchRejectionReason } from '../osu/enums';
import * as relations from './relations';
import * as schema from './schema';
import { syncTournamentDateRange } from './sync-tournament-date-range';

type MergeClient = Pick<
  NodePgDatabase<typeof schema & typeof relations>,
  'select' | 'insert' | 'update' | 'delete' | 'query'
>;

/** A match a merge deletes, as its match_merges record keeps it. */
export interface MergedMatch {
  id: number;
  osuId: number;
  isLazer: boolean;
  name: string;
  tournamentId: number;
}

/**
 * Merges the children into the parent: moves their games, records each child
 * in match_merges against the parent, and deletes the children. Matches merged
 * into a child earlier now lead to the parent, which holds their games. A
 * game the parent already holds stays as it is, and the child's copy goes
 * with the child. Returns how many games moved.
 */
export async function mergeMatchesInto(
  db: MergeClient,
  parentMatchId: number,
  children: readonly MergedMatch[]
): Promise<number> {
  if (children.length === 0) {
    return 0;
  }

  const childIds = children.map((child) => child.id);

  // The children keep their audit history. Their roster choices applied to
  // a different set of games, so send the combined match back to the queue.
  const [review] = await db
    .select({ id: schema.matches.id })
    .from(schema.matches)
    .leftJoin(
      schema.matchRosterIssues,
      eq(schema.matches.id, schema.matchRosterIssues.matchId)
    )
    .where(
      and(
        inArray(schema.matches.id, [parentMatchId, ...childIds]),
        or(
          isNotNull(schema.matches.rosterResolution),
          isNotNull(schema.matchRosterIssues.matchId),
          sql`(${schema.matches.rejectionReason} & ${MatchRejectionReason.FailedTeamVsConversion}) <> 0`
        )
      )
    )
    .limit(1);
  if (review)
    await db
      .insert(schema.matchRosterIssues)
      .values({ matchId: parentMatchId, reason: 'merge' })
      .onConflictDoUpdate({
        target: schema.matchRosterIssues.matchId,
        set: { reason: 'merge' },
      });

  const movedGames = await db
    .update(schema.games)
    .set({ matchId: parentMatchId })
    .where(
      and(
        inArray(schema.games.matchId, childIds),
        sql`not exists (select 1 from ${schema.games} as parent_game where parent_game.match_id = ${parentMatchId} and parent_game.osu_id = "games"."osu_id")`
      )
    )
    .returning({ id: schema.games.id });

  // The match id is the surviving submission's scope. Keep decisions for
  // its moved games. A conflicting key aborts the merge.
  for (const table of [schema.removedGames, schema.removedScores]) {
    await db
      .update(table)
      .set({ matchId: parentMatchId })
      .where(inArray(table.matchId, childIds));
  }

  await db
    .update(schema.matchMerges)
    .set({ matchId: parentMatchId })
    .where(inArray(schema.matchMerges.matchId, childIds));

  await db.insert(schema.matchMerges).values(
    children.map((child) => ({
      matchId: parentMatchId,
      mergedMatchId: child.id,
      osuId: child.osuId,
      isLazer: child.isLazer,
      name: child.name,
    }))
  );

  await db.delete(schema.matches).where(inArray(schema.matches.id, childIds));

  const parent = await db.query.matches.findFirst({
    columns: { tournamentId: true },
    where: eq(schema.matches.id, parentMatchId),
  });
  const tournamentIds = new Set(children.map((child) => child.tournamentId));
  if (parent) {
    tournamentIds.add(parent.tournamentId);
  }
  for (const tournamentId of tournamentIds) {
    await syncTournamentDateRange(db, tournamentId);
  }

  return movedGames.length;
}

/**
 * The match, other than `matchId`, that already holds games with these osu!
 * game IDs, or null when no other match does. Refuse ambiguous destinations.
 */
export async function findMatchHoldingGames(
  db: MergeClient,
  matchId: number,
  osuGameIds: readonly number[],
  isLazer: boolean
): Promise<number | null> {
  if (osuGameIds.length === 0) {
    return null;
  }

  const [holder, conflict] = await db
    .select({ matchId: schema.games.matchId, games: count() })
    .from(schema.games)
    .innerJoin(schema.matches, eq(schema.matches.id, schema.games.matchId))
    .where(
      and(
        inArray(schema.games.osuId, [...osuGameIds]),
        eq(schema.matches.isLazer, isLazer),
        ne(schema.games.matchId, matchId)
      )
    )
    .groupBy(schema.games.matchId)
    .orderBy(desc(count()), schema.games.matchId)
    .limit(2);
  if (conflict) throw new Error('Games belong to multiple matches');

  return holder?.matchId ?? null;
}

/** After validating players and beatmaps, keep the original game of each
 * score and redirect older merged games to the same surviving game. */
export async function mergeGameScoresInto(
  tx: Pick<
    NodePgDatabase<typeof schema & typeof relations>,
    'update' | 'delete' | 'execute'
  >,
  parentId: number,
  children: number[]
) {
  await tx
    .update(schema.removedGames)
    .set({ destinationGameId: parentId })
    .where(inArray(schema.removedGames.destinationGameId, children));
  const moved = await tx
    .update(schema.gameScores)
    .set({ gameId: parentId })
    .where(inArray(schema.gameScores.gameId, children))
    .returning({ id: schema.gameScores.id });
  await tx.execute(
    sql`SELECT set_config('otr.merge_into',${String(parentId)},true)`
  );
  await tx.delete(schema.games).where(inArray(schema.games.id, children));
  await tx.execute(sql`SELECT set_config('otr.merge_into','',true)`);
  return moved.length;
}
