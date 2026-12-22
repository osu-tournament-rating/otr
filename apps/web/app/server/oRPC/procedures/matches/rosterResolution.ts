import { createHash } from 'node:crypto';
import { ORPCError } from '@orpc/server';
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  type SQL,
  ne,
  or,
  sql,
} from 'drizzle-orm';

import { resolveDuel } from '@otr/core/osu/duel';
import { withAdminEdit } from '@otr/core/db';
import * as schema from '@otr/core/db/schema';
import { enqueueJob, JobQueue } from '@otr/core/jobs';
import {
  MatchRejectionReason,
  TeamType,
  VerificationStatus,
} from '@otr/core/osu';
import {
  normalizeRosters,
  compatibleRosters,
  rosterGames,
  validRosters,
  type RosterSides,
} from '@otr/core/osu/roster';
import type { DatabaseClient } from '@/lib/db';
import { ensureAdminSession } from '../shared/adminGuard';
import { getCorrelationId } from '../logging/helpers';

type Context = {
  db: DatabaseClient;
  session: Parameters<typeof ensureAdminSession>[0];
};
type Reader = Pick<DatabaseClient, 'select'>;
type SaveRosterInput = {
  matchId: number;
  revision: string;
  sides: RosterSides | null;
};
const { tournaments, matches, games, gameScores, players, matchRosterIssues } =
  schema;

function activePlays(db: Reader, condition: SQL) {
  return db
    .select({
      matchId: games.matchId,
      gameId: games.id,
      teamType: games.teamType,
      gameStatus: games.verificationStatus,
      gameReason: games.rejectionReason,
      scoreId: gameScores.id,
      playerId: players.id,
      username: players.username,
      team: gameScores.team,
      score: gameScores.score,
      scoreStatus: gameScores.verificationStatus,
    })
    .from(games)
    .innerJoin(matches, eq(matches.id, games.matchId))
    .innerJoin(gameScores, eq(gameScores.gameId, games.id))
    .innerJoin(players, eq(players.id, gameScores.playerId))
    .where(condition)
    .orderBy(games.startTime, games.id, gameScores.id);
}
function eligiblePlays(
  rows: Awaited<ReturnType<typeof activePlays>>,
  verifiedOnly: boolean
) {
  const grouped = Array.from(
    Map.groupBy(rows, (r) => r.gameId),
    ([id, items]) => ({
      id,
      teamType: items[0]!.teamType,
      verificationStatus: items[0]!.gameStatus,
      rejectionReason: items[0]!.gameReason,
      scores: items.map((s) => ({
        playerId: s.playerId,
        username: s.username,
        score: s.score,
        team: s.team,
        verificationStatus: s.scoreStatus,
      })),
    })
  );

  return rosterGames(grouped, verifiedOnly);
}

/** A targeted queue, independent of the verification status and reviewer. */
export async function rosterIssues(db: Reader, tournamentIds?: number[]) {
  if (tournamentIds?.length === 0) return [];
  const candidates = await db
    .select({
      decision: matches.rosterResolution,
      matchId: matches.id,
      name: matches.name,
      tournamentId: matches.tournamentId,
      tournamentName: tournaments.name,
      status: matches.verificationStatus,
      reason: sql<string>`coalesce(${matchRosterIssues.reason},'checks')`,
    })
    .from(matches)
    .innerJoin(tournaments, eq(tournaments.id, matches.tournamentId))
    .leftJoin(matchRosterIssues, eq(matchRosterIssues.matchId, matches.id))
    .where(
      and(
        tournamentIds ? inArray(tournaments.id, tournamentIds) : undefined,
        eq(tournaments.lobbySize, 1),
        ne(tournaments.verificationStatus, VerificationStatus.Rejected),
        ne(matches.verificationStatus, VerificationStatus.Rejected),
        or(
          isNotNull(matchRosterIssues.matchId),
          and(
            eq(matches.verificationStatus, VerificationStatus.PreRejected),
            sql`(${matches.rejectionReason} & ${MatchRejectionReason.FailedTeamVsConversion}) <> 0`
          )
        )
      )
    )
    .orderBy(asc(tournaments.name), asc(matches.id));
  // Earlier checks flagged oversized games and unsupported team types.
  // An unambiguous duel or a match with no pair cannot use a roster fix.
  // Keep explicit holds and stale admin decisions visible.
  const ids = candidates
    .filter((x) => x.reason === 'checks')
    .map((x) => x.matchId);
  const byMatch = Map.groupBy(
    ids.length ? await activePlays(db, inArray(games.matchId, ids)) : [],
    (r) => r.matchId
  );
  return candidates.flatMap(({ decision, ...item }) => {
    if (item.reason !== 'checks') return [item];
    const games = eligiblePlays(byMatch.get(item.matchId) ?? [], false);
    if (decision) return validRosters(games, decision) ? [] : [item];
    return !games.length || resolveDuel(1, games) ? [] : [item];
  });
}

export async function readRoster(db: Reader, matchId: number) {
  const [match] = await db
    .select({
      id: matches.id,
      tournamentId: matches.tournamentId,
      name: matches.name,
      status: matches.verificationStatus,
      tournamentStatus: tournaments.verificationStatus,
      lobbySize: tournaments.lobbySize,
      decision: matches.rosterResolution,
      issue: matchRosterIssues.reason,
    })
    .from(matches)
    .innerJoin(tournaments, eq(tournaments.id, matches.tournamentId))
    .leftJoin(matchRosterIssues, eq(matchRosterIssues.matchId, matches.id))
    .where(eq(matches.id, matchId));
  if (!match) throw new ORPCError('NOT_FOUND', { message: 'Match not found' });
  if (match.lobbySize !== 1)
    throw new ORPCError('BAD_REQUEST', {
      message: 'You can edit rosters only for 1v1 tournaments.',
    });
  const rows = await activePlays(db, eq(games.matchId, matchId));
  const eligible = eligiblePlays(
    rows,
    match.status === VerificationStatus.Verified
  );
  const locked =
    match.status === VerificationStatus.Rejected ||
    match.tournamentStatus === VerificationStatus.Rejected;
  const supported =
    !!match.issue ||
    !!match.decision ||
    eligible.some(
      (g) =>
        g.teamType === TeamType.HeadToHead ||
        (g.scores.length === 2 && g.scores[0]!.team === g.scores[1]!.team)
    );
  return {
    ...match,
    games: eligible,
    locked,
    supported,
    revision: createHash('sha256')
      .update(JSON.stringify([match, rows]))
      .digest('hex'),
  };
}

export async function saveRoster(context: Context, input: SaveRosterInput) {
  const { adminUserId } = ensureAdminSession(context.session);
  return context.db.transaction(async (tx) => {
    // Revalidate under the same parent-first locks as a refetch. A changed
    // score, player, or verification decision invalidates the preview.
    await tx.execute(
      sql`SELECT t.id FROM tournaments t JOIN matches m ON m.tournament_id=t.id WHERE m.id=${input.matchId} FOR UPDATE OF t`
    );
    await tx.execute(
      sql`SELECT id FROM matches WHERE id=${input.matchId} FOR UPDATE`
    );
    await tx.execute(
      sql`SELECT id FROM games WHERE match_id=${input.matchId} ORDER BY id FOR UPDATE`
    );
    await tx.execute(
      sql`SELECT s.id FROM game_scores s JOIN games g ON s.game_id=g.id WHERE g.match_id=${input.matchId} ORDER BY s.id FOR UPDATE OF s`
    );
    const current = await readRoster(tx, input.matchId);
    if (current.locked)
      throw new ORPCError('BAD_REQUEST', {
        message:
          current.tournamentStatus === VerificationStatus.Rejected
            ? "You can't edit rosters in a rejected tournament."
            : "You can't edit rosters for a rejected match.",
      });
    if (current.revision !== input.revision)
      throw new ORPCError('CONFLICT', {
        message: 'The match changed. Reopen the roster editor before you save.',
      });
    if (!current.supported)
      throw new ORPCError('BAD_REQUEST', {
        message: current.games.length
          ? 'All eligible games have team assignments.'
          : 'This match has no eligible games.',
      });
    if (input.sides && !validRosters(current.games, input.sides))
      throw new ORPCError('BAD_REQUEST', {
        message:
          'Assign each player to one team. Put opponents on different teams.',
      });
    const decision = input.sides ? normalizeRosters(input.sides) : null;
    const tournamentId = current.tournamentId;
    const same = JSON.stringify(decision) === JSON.stringify(current.decision);
    if (same && (!decision || !current.issue)) return { changed: false };
    if (decision) {
      const others = await tx
        .select({ decision: matches.rosterResolution })
        .from(matches)
        .where(
          and(
            eq(matches.tournamentId, tournamentId),
            ne(matches.id, current.id),
            ne(matches.verificationStatus, VerificationStatus.Rejected),
            isNotNull(matches.rosterResolution)
          )
        );
      // A verified game is an opposing pair even without a manual decision.
      const played = await activePlays(
        tx,
        and(
          eq(matches.tournamentId, tournamentId),
          ne(matches.id, current.id),
          eq(matches.verificationStatus, VerificationStatus.Verified)
        )!
      );
      const opponents = eligiblePlays(played, true).flatMap(
        ({ scores, teamType }): RosterSides[] => {
          if (
            scores.length !== 2 ||
            ![TeamType.HeadToHead, TeamType.TeamVs].includes(teamType)
          )
            return [];
          return [[[scores[0]!.playerId], [scores[1]!.playerId]]];
        }
      );
      if (
        !compatibleRosters([
          decision,
          ...others.map((m) => m.decision!),
          ...opponents,
        ])
      )
        throw new ORPCError('CONFLICT', {
          message:
            'These rosters conflict with another match in this tournament. Check the team sheet.',
        });
    }
    if (!same)
      await withAdminEdit(tx, adminUserId, 'matches', current.id, () =>
        tx
          .update(matches)
          .set({ rosterResolution: decision, updated: sql`CURRENT_TIMESTAMP` })
          .where(eq(matches.id, current.id))
      );
    if (decision)
      await tx
        .delete(matchRosterIssues)
        .where(eq(matchRosterIssues.matchId, current.id));
    else
      await tx
        .insert(matchRosterIssues)
        .values({ matchId: current.id, reason: 'cleared' })
        .onConflictDoNothing();
    const job = {
      tournamentId,
      correlationId: getCorrelationId(context),
      requestedByUserId: adminUserId,
      explicit: true,
    };
    if (
      current.status === VerificationStatus.Verified &&
      current.tournamentStatus === VerificationStatus.Verified
    ) {
      // Clearing an ambiguous assignment must not erase a previously rated result.
      if (decision)
        await enqueueJob(tx, JobQueue.TournamentStats, {
          ...job,
          payload: { tournamentId },
        });
    } else {
      await enqueueJob(tx, JobQueue.TournamentChecks, {
        ...job,
        payload: { tournamentId, overrideVerifiedState: false },
      });
    }
    return { changed: true };
  });
}
