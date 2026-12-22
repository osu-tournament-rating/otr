import { inferTournament } from '@otr/core/osu/inference';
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
import { syncAutomaticRosterIssues } from '@otr/core/db/roster-issues';
import * as schema from '@otr/core/db/schema';
import { enqueueJob, JobQueue } from '@otr/core/jobs';
import {
  MatchRejectionReason,
  TeamType,
  VerificationStatus,
} from '@otr/core/osu';
import {
  normalizeRosters,
  rosterComponents,
  seriesRosters,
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

/** The all-tournaments queue reads worker flags and explicit admin holds. */
async function queuedRosterIssues(db: Reader, tournamentIds?: number[]) {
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
  // A save can supersede a pending pre-rejection. Confirm the decision
  // still fits the full tournament before removing it from the queue.
  const settled = new Set<number>();
  const pending = candidates.filter((m) => m.decision && m.reason === 'checks');
  for (const [id, rows] of Map.groupBy(pending, (row) => row.tournamentId)) {
    const scope = await readEvidence(db, id);
    const solution = inferTournament(
      activeSeries(scope.series, false),
      scope.t.maximum
    );
    for (const row of rows)
      if (solution.matches.get(row.matchId)?.status === 'confirmed')
        settled.add(row.matchId);
  }
  // Earlier checks flagged oversized games and unsupported team types.
  // An unambiguous duel or a match with no pair cannot use a roster fix.
  // Keep explicit holds and stale admin decisions visible.
  const ids = candidates
    .filter((x) => !x.decision && x.reason === 'checks')
    .map((x) => x.matchId);
  const byMatch = Map.groupBy(
    ids.length ? await activePlays(db, inArray(games.matchId, ids)) : [],
    (r) => r.matchId
  );
  return candidates.flatMap(({ decision, ...item }) => {
    if (settled.has(item.matchId)) return [];
    if (item.reason !== 'checks' || decision) return [item];
    const games = eligiblePlays(byMatch.get(item.matchId) ?? [], false);
    return !games.length || resolveDuel(1, games) ? [] : [item];
  });
}

type Transaction = Parameters<Parameters<DatabaseClient['transaction']>[0]>[0];
const fingerprint = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function readEvidence(db: Reader, tournamentId: number) {
  const [t] = await db
    .select({
      id: tournaments.id,
      name: tournaments.name,
      lobbySize: tournaments.lobbySize,
      status: tournaments.verificationStatus,
      maximum: tournaments.maxRosterSize,
    })
    .from(tournaments)
    .where(eq(tournaments.id, tournamentId));
  if (!t) throw new ORPCError('NOT_FOUND', { message: 'Tournament not found' });
  if (t.lobbySize !== 1)
    throw new ORPCError('BAD_REQUEST', {
      message: 'You can review rosters only for 1v1 tournaments.',
    });
  const { series, records, rows } = await readSeries(db, [t.id]);
  return { t, series, revision: fingerprint([t, records, rows]) };
}

// Read all selected tournaments in one batch. Keep their inference independent.
async function readSeries(db: Reader, ids: number[]) {
  const condition = and(
    inArray(matches.tournamentId, ids),
    ne(matches.verificationStatus, VerificationStatus.Rejected)
  )!;
  const records = await db
    .select({
      id: matches.id,
      tournamentId: matches.tournamentId,
      name: matches.name,
      status: matches.verificationStatus,
      decision: matches.rosterResolution,
    })
    .from(matches)
    .where(condition)
    .orderBy(matches.id);
  const rows = await activePlays(db, condition);
  const byMatch = Map.groupBy(rows, (r) => r.matchId);
  const series = records.map((m) => ({
    ...m,
    games: eligiblePlays(
      byMatch.get(m.id) ?? [],
      m.status === VerificationStatus.Verified
    ),
  }));
  return { series, records, rows };
}

type Scope = Awaited<ReturnType<typeof readEvidence>>;
function activeSeries(series: Scope['series'], verifiedOnly: boolean) {
  return series.filter(
    (m) =>
      m.games.length &&
      (!verifiedOnly || m.status === VerificationStatus.Verified)
  );
}

// A scoped page can open before the worker has calculated statistics.
// Include live conflicts without creating queue rows on a read. A stored
// merge or cleared decision takes precedence even if the split is now clear.
export async function rosterIssues(db: Reader, tournamentIds?: number[]) {
  const issues = await queuedRosterIssues(db, tournamentIds);
  if (!tournamentIds?.length) return issues;
  const selected = await db
    .select({
      id: tournaments.id,
      name: tournaments.name,
      status: tournaments.verificationStatus,
      maximum: tournaments.maxRosterSize,
    })
    .from(tournaments)
    .where(
      and(
        inArray(tournaments.id, tournamentIds),
        eq(tournaments.lobbySize, 1),
        ne(tournaments.verificationStatus, VerificationStatus.Rejected)
      )
    )
    .orderBy(tournaments.name, tournaments.id);
  if (!selected.length) return issues;
  const { series } = await readSeries(
    db,
    selected.map((t) => t.id)
  );
  const byTournament = Map.groupBy(series, (m) => m.tournamentId);
  const listed = new Set(issues.map((i) => i.matchId));
  for (const t of selected) {
    const active = activeSeries(
      byTournament.get(t.id) ?? [],
      t.status === VerificationStatus.Verified
    );
    const solved = inferTournament(active, t.maximum);
    for (const m of active) {
      if (listed.has(m.id) || solved.matches.get(m.id)?.sides) continue;
      issues.push({
        matchId: m.id,
        name: m.name,
        tournamentId: t.id,
        tournamentName: t.name,
        status: m.status,
        reason: 'inference',
      });
    }
  }
  return issues;
}

/** The roster page never lists a registered substitute who did not play. */
export async function tournamentRosters(db: Reader, id: number) {
  const [scope, issues] = await Promise.all([
    readEvidence(db, id),
    queuedRosterIssues(db, [id]),
  ]);
  const { t, revision } = scope;
  const verifiedOnly = t.status === VerificationStatus.Verified;
  const active = activeSeries(scope.series, verifiedOnly);
  const names = new Map(
    active.flatMap((m) =>
      m.games.flatMap((g) =>
        g.scores.map((s) => [s.playerId, s.username] as const)
      )
    )
  );
  const solved = inferTournament(active, t.maximum);
  // A proposed split is not a resolution while the queue still asks for
  // confirmation. Count queued matches even when they have no usable pairs.
  const held = new Set(
    issues
      .filter((m) => !verifiedOnly || m.status === VerificationStatus.Verified)
      .map((m) => m.matchId)
  );
  const groups = solved.groups.map((group) =>
    group.map((id) => ({ id, username: names.get(id) ?? null }))
  );
  return {
    id,
    name: t.name,
    maximum: t.maximum,
    revision,
    verifiedOnly,
    locked: t.status === VerificationStatus.Rejected,
    activePlayers: names.size,
    series: new Set([...solved.matches.keys(), ...held]).size,
    resolved: [...solved.matches].filter(([id, s]) => s.sides && !held.has(id))
      .length,
    groups,
  };
}

// Match, game and score edits can change the other lobbies that prove a
// split. Lock a single tournament in a consistent order before re-reading it.
async function lockEvidence(tx: Transaction, id: number) {
  await tx.execute(sql`SELECT id FROM tournaments WHERE id=${id} FOR UPDATE`);
  await tx.execute(
    sql`SELECT id FROM matches WHERE tournament_id=${id} ORDER BY id FOR UPDATE`
  );
  await tx.execute(
    sql`SELECT g.id FROM games g JOIN matches m ON g.match_id=m.id WHERE m.tournament_id=${id} ORDER BY g.id FOR UPDATE OF g`
  );
  await tx.execute(
    sql`SELECT s.id FROM game_scores s JOIN games g ON s.game_id=g.id JOIN matches m ON m.id=g.match_id WHERE m.tournament_id=${id} ORDER BY s.id FOR UPDATE OF s`
  );
}
async function refreshRosters(
  tx: Transaction,
  scope: Scope,
  context: Context,
  adminUserId: number,
  refreshStats = true
) {
  const tournamentId = scope.t.id;
  const job = {
    tournamentId,
    requestedByUserId: adminUserId,
    explicit: true,
    correlationId: getCorrelationId(context),
  };
  if (
    refreshStats &&
    scope.t.status === VerificationStatus.Verified &&
    scope.series.some((m) => m.status === VerificationStatus.Verified)
  )
    await enqueueJob(tx, JobQueue.TournamentStats, {
      ...job,
      payload: { tournamentId },
    });
  if (
    scope.t.status !== VerificationStatus.Verified ||
    scope.series.some((m) => m.status !== VerificationStatus.Verified)
  )
    await enqueueJob(tx, JobQueue.TournamentChecks, {
      ...job,
      payload: { tournamentId, overrideVerifiedState: false },
    });
}

export async function saveRosterLimit(
  context: Context,
  input: { tournamentId: number; maximum: number | null; revision: string }
) {
  const { adminUserId } = ensureAdminSession(context.session);
  return context.db.transaction(async (tx) => {
    await lockEvidence(tx, input.tournamentId);
    const scope = await readEvidence(tx, input.tournamentId);
    if (scope.t.status === VerificationStatus.Rejected)
      throw new ORPCError('BAD_REQUEST', {
        message: 'This tournament is rejected.',
      });
    if (scope.revision !== input.revision)
      throw new ORPCError('CONFLICT', {
        message:
          'The tournament changed. Reload the roster page before you save.',
      });
    const maximum = input.maximum;
    if (maximum === scope.t.maximum) return { changed: false };
    const decisions = scope.series.filter((m) => m.decision);
    if (
      maximum !== null &&
      !compatibleRosters(
        decisions.map((m) => m.decision!),
        maximum
      )
    )
      throw new ORPCError('CONFLICT', {
        message: 'A confirmed roster exceeds this limit. Check the team sheet.',
      });
    await withAdminEdit(
      tx,
      adminUserId,
      'tournaments',
      input.tournamentId,
      () =>
        tx
          .update(tournaments)
          .set({ maxRosterSize: maximum, updated: sql`CURRENT_TIMESTAMP` })
          .where(eq(tournaments.id, input.tournamentId))
    );
    // Reflect a changed limit immediately, before the statistics job runs.
    if (scope.t.status === VerificationStatus.Verified) {
      const verified = activeSeries(scope.series, true);
      const { matches } = inferTournament(verified, maximum);
      await syncAutomaticRosterIssues(
        tx,
        [...matches.keys()],
        [...matches].filter(([, r]) => !r.sides).map(([id]) => id)
      );
    }
    await refreshRosters(tx, scope, context, adminUserId);
    return { changed: true };
  });
}

function conflictEvidence(
  active: Scope['series'],
  matchId: number,
  eligible: Scope['series'][number]['games']
) {
  const groups = rosterComponents(eligible);
  if (!groups) {
    // One accidental extra game can make every split impossible. Surface
    // a unique candidate for inspection, without rejecting anything.
    const candidates =
      eligible.length <= 64
        ? eligible.filter(
            (g) =>
              rosterComponents(eligible.filter((x) => g.id !== x.id))?.length
          )
        : [];
    return {
      gameId: candidates.length === 1 ? candidates[0]!.id : null,
      related: [],
    };
  }
  const native = seriesRosters(eligible);
  if (native?.native && groups.length > 1) groups.push(native.sides);
  const related = new Map<number, { matchId: number; names: string[] }>();
  for (const m of active) {
    if (m.id === matchId) continue;
    for (const g of m.games) {
      const [a, b] = g.scores;
      if (
        g.scores.length === 2 &&
        a &&
        b &&
        groups.some((group) =>
          group.some(
            (side) => side.includes(a.playerId) && side.includes(b.playerId)
          )
        )
      ) {
        related.set(m.id, {
          matchId: m.id,
          names: [a, b].map(
            (player) => player.username ?? '#' + player.playerId
          ),
        });
        break;
      }
    }
  }
  return { gameId: null, related: [...related.values()] };
}

async function loadReview(db: Reader, matchId: number) {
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
  const scope = await readEvidence(db, match.tournamentId);
  const active = activeSeries(
    scope.series,
    match.status === VerificationStatus.Verified
  );
  const eligible = active.find((m) => m.id === matchId)?.games ?? [];
  const solution = inferTournament(active, scope.t.maximum);
  // A prior decision with a different set of players remains in the audit
  // and blocks publication. Preview the new lineup without requiring the
  // admin to clear it in a separate write.
  const preview =
    match.decision && !validRosters(eligible, match.decision)
      ? inferTournament(
          active.map((m) => (m.id === matchId ? { ...m, decision: null } : m)),
          scope.t.maximum
        )
      : solution;
  const inference = preview.matches.get(matchId) ?? null;
  const conflict =
    inference?.status === 'conflict' || inference?.status === 'invalid'
      ? conflictEvidence(active, matchId, eligible)
      : null;
  const locked =
    match.status === VerificationStatus.Rejected ||
    match.tournamentStatus === VerificationStatus.Rejected;
  const supported =
    !!match.issue ||
    !!match.decision ||
    (!!inference && !inference.native && inference.status !== 'duel') ||
    eligible.some(
      (g) =>
        g.teamType === TeamType.HeadToHead ||
        (g.scores.length === 2 && g.scores[0]!.team === g.scores[1]!.team)
    );
  const review = {
    ...match,
    games: eligible,
    locked,
    supported,
    maximum: scope.t.maximum,
    inference,
    conflict,
    revision: fingerprint([match, scope.revision]),
  };
  return { scope, active, review, solution };
}

export async function readRoster(db: Reader, matchId: number) {
  return (await loadReview(db, matchId)).review;
}

export async function saveRoster(context: Context, input: SaveRosterInput) {
  const { adminUserId } = ensureAdminSession(context.session);
  return context.db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ id: matches.tournamentId })
      .from(matches)
      .where(eq(matches.id, input.matchId));
    if (!owner)
      throw new ORPCError('NOT_FOUND', { message: 'Match not found' });
    await lockEvidence(tx, owner.id);
    const {
      review: current,
      scope,
      active,
      solution,
    } = await loadReview(tx, input.matchId);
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
    const same = JSON.stringify(decision) === JSON.stringify(current.decision);
    if (same && (!decision || !current.issue)) return { changed: false };
    if (decision) {
      const others = scope.series
        .filter((m) => m.id !== current.id && m.decision)
        .map((m) => m.decision!);
      const opponents = scope.series
        .filter(
          (m) => m.status === VerificationStatus.Verified && m.id !== current.id
        )
        .flatMap((m) =>
          m.games.flatMap(({ scores, teamType }): RosterSides[] =>
            scores.length === 2 &&
            [TeamType.HeadToHead, TeamType.TeamVs].includes(teamType)
              ? [[[scores[0]!.playerId], [scores[1]!.playerId]]]
              : []
          )
        );
      const proposed = inferTournament(
        active.map((m) => (m.id === current.id ? { ...m, decision } : m)),
        scope.t.maximum
      );
      if (
        !compatibleRosters(
          [decision, ...others, ...opponents],
          scope.t.maximum
        ) ||
        [...proposed.matches].some(
          ([id, result]) =>
            result.status === 'conflict' &&
            solution.matches.get(id)?.status !== 'conflict'
        ) ||
        proposed.matches.get(current.id)?.status !== 'confirmed'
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
        .onConflictDoUpdate({
          target: matchRosterIssues.matchId,
          set: { reason: 'cleared' },
        });
    await refreshRosters(tx, scope, context, adminUserId, decision !== null);
    return { changed: true };
  });
}
