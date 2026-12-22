import { afterAll, beforeEach, describe, it, expect } from 'bun:test';
import { eq, sql } from 'drizzle-orm';
import {
  Team,
  TeamType,
  Ruleset,
  VerificationStatus,
  MatchRejectionReason,
  GameRejectionReason,
  ScoreRejectionReason,
} from '@otr/core/osu';
import { JobQueue } from '@otr/core/jobs';
import * as schema from '@otr/core/db/schema';
import type { RosterSides } from '@otr/core/osu/roster';
import {
  saveRoster,
  tournamentRosters,
  saveRosterLimit,
  readRoster,
  rosterIssues,
} from '../matches/rosterResolution';
import {
  createTestDb,
  adminSession,
  seedAdminUser,
  removePlayers,
  testDatabaseUrl,
  deleteJobs,
  transactionFaults,
} from './test-utils';

const name = 'manual-roster-resolution';
const baseId = 991_331_500;
const users = [0, 1, 2, 3, 4].map((i) => baseId + i);
describe.skipIf(!testDatabaseUrl)('roster resolution', () => {
  const { db, pool } = createTestDb(testDatabaseUrl!);
  let admin = 0,
    tid = 0,
    mid = 0,
    players: number[] = [],
    sid = 0;
  const context = () => ({ db, session: adminSession(admin) });
  const cleanup = async () => {
    if (admin) await deleteJobs(db, admin);
    await db
      .delete(schema.tournaments)
      .where(eq(schema.tournaments.name, name));
    await removePlayers(db, [...users.slice(1), baseId + 5]);
  };
  const stored = async () =>
    db.query.matches.findFirst({
      where: eq(schema.matches.id, mid),
      with: { modifications: { with: { audit: true } } },
    });
  beforeEach(async () => {
    await cleanup();
    admin ||= await seedAdminUser(db, baseId);
    players = (
      await db
        .insert(schema.players)
        .values(
          users.slice(1).map((osuId, i) => ({ osuId, username: 'roster' + i }))
        )
        .returning()
    ).map((p) => p.id);
    const [t] = await db
      .insert(schema.tournaments)
      .values({
        name,
        abbreviation: 'RS',
        ruleset: Ruleset.Osu,
        forumUrl: 'https://osu.ppy.sh/community/forums/topics/' + baseId,
        rankRangeLowerBound: 1,
        lobbySize: 1,
        verificationStatus: VerificationStatus.Verified,
      })
      .returning();
    tid = t!.id;
    const [m] = await db
      .insert(schema.matches)
      .values({
        osuId: baseId,
        name: 'RS: (Alpha) vs (Beta)',
        tournamentId: tid,
        startTime: '2025-01-01T12:00:00Z',
        verificationStatus: VerificationStatus.Verified,
        verifiedByUserId: admin,
      })
      .returning();
    mid = m!.id;
    for (const [i, pair] of [
      [0, 2],
      [1, 2],
      [0, 3],
    ].entries()) {
      const [g] = await db
        .insert(schema.games)
        .values({
          osuId: baseId + i,
          matchId: mid,
          scoringType: 3,
          ruleset: Ruleset.Osu,
          teamType: TeamType.HeadToHead,
          mods: 0,
          verificationStatus: VerificationStatus.Verified,
        })
        .returning();
      const [s] = await db
        .insert(schema.gameScores)
        .values(
          pair.map((index, j) => ({
            gameId: g!.id,
            playerId: players[index]!,
            team: Team.NoTeam,
            verificationStatus: VerificationStatus.Verified,
            rejectionReason: 0,
            placement: j + 1,
            rawScore: 5000 - j * 2000,
            accuracy: 0.97,
            maxCombo: 450,
            grade: 1,
            mods: 0,
            legacyTotalScore: 0,
            pass: true,
            isPerfectCombo: false,
            legacyPerfect: false,
            ruleset: Ruleset.Osu,
          }))
        )
        .returning();
      sid = s!.id;
    }
    await db
      .insert(schema.matchRosterIssues)
      .values({ matchId: mid, reason: 'statistics' });
  });
  afterAll(async () => {
    await cleanup();
    await removePlayers(db, [baseId]);
    await pool.end();
  });
  const sides = (): RosterSides => [players.slice(0, 2), players.slice(2)];
  const review = () => readRoster(db, mid);
  const input = async () => ({
    matchId: mid,
    revision: (await review()).revision,
    sides: sides(),
  });
  it('lists an unresolved match before a stats job records the issue', async () => {
    await db
      .delete(schema.matchRosterIssues)
      .where(eq(schema.matchRosterIssues.matchId, mid));
    // Without the game between players 0 and 2 the two pairs are disconnected.
    const bridge = sql`game_id IN (SELECT id FROM games WHERE osu_id = ${baseId}) AND player_id = ${players[0]}`;
    await db
      .update(schema.gameScores)
      .set({ verificationStatus: VerificationStatus.Rejected })
      .where(bridge);

    expect(await tournamentRosters(db, tid)).toMatchObject({
      series: 1,
      resolved: 0,
    });
    const issue = {
      matchId: mid,
      tournamentId: tid,
      status: VerificationStatus.Verified,
      name: 'RS: (Alpha) vs (Beta)',
    };
    expect(await rosterIssues(db, [tid])).toMatchObject([issue]);
    expect(await rosterIssues(db, [tid, 2147483647])).toMatchObject([issue]);
    expect(
      await db.query.matchRosterIssues.findFirst({
        where: eq(schema.matchRosterIssues.matchId, mid),
      })
    ).toBeUndefined();

    await db
      .insert(schema.matchRosterIssues)
      .values({ matchId: mid, reason: 'merge' });
    expect(await rosterIssues(db, [tid])).toMatchObject([
      { ...issue, reason: 'merge' },
    ]);
    await db
      .update(schema.gameScores)
      .set({ verificationStatus: VerificationStatus.Verified })
      .where(bridge);
    expect(await rosterIssues(db, [tid])).toMatchObject([
      { ...issue, reason: 'merge' },
    ]);
    await saveRoster(context(), await input());
    expect(await rosterIssues(db, [tid])).toEqual([]);
    expect((await tournamentRosters(db, tid)).resolved).toBe(1);
  });

  it('counts a match as resolved only after its queued decision is released', async () => {
    expect(await tournamentRosters(db, tid)).toMatchObject({
      series: 1,
      resolved: 0,
    });
    await saveRoster(context(), await input());
    expect((await tournamentRosters(db, tid)).resolved).toBe(1);
    await saveRoster(context(), { ...(await input()), sides: null });
    expect((await tournamentRosters(db, tid)).resolved).toBe(0);
  });

  it('updates verified roster issues with the limit and retains explicit holds', async () => {
    const change = async (maximum: number | null) =>
      saveRosterLimit(context(), {
        tournamentId: tid,
        maximum,
        revision: (await tournamentRosters(db, tid)).revision,
      });
    await change(2);
    expect(await rosterIssues(db, [tid])).toEqual([]);
    await change(1);
    expect(await rosterIssues(db, [tid])).toMatchObject([
      {
        matchId: mid,
        status: VerificationStatus.Verified,
        reason: 'statistics',
      },
    ]);
    await change(null);
    expect(await rosterIssues(db, [tid])).toEqual([]);
    await saveRoster(context(), await input());
    await saveRoster(context(), { ...(await input()), sides: null });
    await change(2);
    expect(await rosterIssues(db, [tid])).toMatchObject([
      { matchId: mid, reason: 'cleared' },
    ]);
  });

  it('audits a documented roster limit, queues statistics and rejects stale limits and oversized sides', async () => {
    const previous = await tournamentRosters(db, tid);
    expect(previous.maximum).toBeNull();
    expect(previous.groups.map((g) => g.map((p) => p.id))).toEqual(sides());
    const args = { tournamentId: tid, revision: previous.revision, maximum: 1 };
    await saveRosterLimit(context(), args);
    const t = await db.query.tournaments.findFirst({
      where: eq(schema.tournaments.id, tid),
      with: { modifications: { with: { audit: true } } },
    });
    expect(t).toMatchObject({
      verificationStatus: VerificationStatus.Verified,
      maxRosterSize: 1,
    });
    expect(t?.modifications).toHaveLength(1);
    expect(t?.modifications[0]?.audit).toMatchObject({
      referenceIdLock: tid,
      actionUserId: admin,
      changes: { max_roster_size: { modification: 'set', newValue: 1 } },
    });
    expect(
      (
        await db
          .select()
          .from(schema.jobs)
          .where(eq(schema.jobs.requestedByUserId, admin))
      ).map((j) => j.queue)
    ).toEqual([JobQueue.TournamentStats]);
    await expect(
      saveRosterLimit(context(), { ...args, maximum: 3 })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await review()).inference?.status).toBe('conflict');
    await expect(saveRoster(context(), await input())).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await saveRosterLimit(context(), {
      ...args,
      maximum: null,
      revision: (await tournamentRosters(db, tid)).revision,
    });
    const released = await db.query.tournaments.findFirst({
      where: eq(schema.tournaments.id, tid),
      with: { modifications: true },
    });
    expect(released?.maxRosterSize).toBeNull();
    expect(released?.modifications).toEqual([]);
  });
  it('requires an admin and refuses a limit below a confirmed decision', async () => {
    const limit = async () => ({
      tournamentId: tid,
      maximum: 1,
      revision: (await tournamentRosters(db, tid)).revision,
    });
    await expect(
      saveRosterLimit({ db, session: null }, await limit())
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(
      saveRosterLimit(
        { db, session: { dbUser: { id: admin, scopes: [] } } },
        await limit()
      )
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await saveRoster(context(), await input());
    await expect(
      saveRosterLimit(context(), await limit())
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await stored())?.rosterResolution).toEqual(sides());
  });
  it('invalidates a preview when another match changes the tournament evidence', async () => {
    const args = await input();
    const [m] = await db
      .insert(schema.matches)
      .values({
        tournamentId: tid,
        osuId: baseId + 8,
        verificationStatus: VerificationStatus.Verified,
        rosterResolution: [[players[0]!], [players[2]!]],
      })
      .returning();
    expect((await review()).revision).not.toBe(args.revision);
    await expect(saveRoster(context(), args)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(m!.id).not.toBe(mid);
  });
  it('refuses a limit below a team linked by multiple confirmed lineups', async () => {
    await saveRoster(context(), await input());
    const [extra] = await db
      .insert(schema.players)
      .values({ osuId: baseId + 5, username: 'third teammate' })
      .returning();
    await db.insert(schema.matches).values({
      tournamentId: tid,
      osuId: baseId + 6,
      verificationStatus: VerificationStatus.Verified,
      rosterResolution: [[players[0]!, extra!.id], [players[2]!]],
    });
    const view = await tournamentRosters(db, tid);
    await expect(
      saveRosterLimit(context(), {
        tournamentId: tid,
        maximum: 2,
        revision: view.revision,
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('does not let a valid local decision hide a subsequent tournament conflict', async () => {
    await db
      .update(schema.matches)
      .set({
        verificationStatus: VerificationStatus.PreRejected,
        rejectionReason: MatchRejectionReason.FailedTeamVsConversion,
      })
      .where(eq(schema.matches.id, mid));
    await saveRoster(context(), await input());
    expect(await rosterIssues(db, [tid])).toEqual([]);
    const [other] = await db
      .insert(schema.matches)
      .values({
        tournamentId: tid,
        osuId: baseId + 7,
        verificationStatus: VerificationStatus.Verified,
      })
      .returning();
    const [g] = await db
      .insert(schema.games)
      .values({
        osuId: baseId + 20,
        matchId: other!.id,
        ruleset: 0,
        mods: 0,
        teamType: TeamType.HeadToHead,
        scoringType: 3,
        verificationStatus: VerificationStatus.Verified,
      })
      .returning();
    await db.execute(sql`INSERT INTO game_scores(game_id,player_id,team,raw_score,placement,accuracy,max_combo,pass,legacy_perfect,is_perfect_combo,grade,mods,ruleset,legacy_total_score,verification_status,rejection_reason)
    SELECT DISTINCT ON(player_id) ${g!.id},player_id,team,raw_score,placement,accuracy,max_combo,pass,legacy_perfect,is_perfect_combo,grade,mods,ruleset,legacy_total_score,verification_status,rejection_reason
    FROM game_scores WHERE player_id IN (${players[0]},${players[1]}) ORDER BY player_id,id`);
    expect((await rosterIssues(db, [tid])).map((i) => i.matchId)).toEqual([
      mid,
    ]);
    expect((await review()).conflict?.related.map((m) => m.matchId)).toEqual([
      other!.id,
    ]);
  });
  it('upgrades a stale automatic queue entry when the admin clears the decision', async () => {
    await saveRoster(context(), await input());
    await db
      .insert(schema.matchRosterIssues)
      .values({ matchId: mid, reason: 'statistics' });
    await saveRoster(context(), { ...(await input()), sides: null });
    expect(await rosterIssues(db, [tid])).toMatchObject([
      { matchId: mid, reason: 'cleared' },
    ]);
  });
  it('links the decision to its exact audit and preserves scores and verification', async () => {
    const before = await pool.query('select * from game_scores where id=$1', [
      sid,
    ]);
    expect((await rosterIssues(db, [tid])).map((i) => i.matchId)).toEqual([
      mid,
    ]);
    const args = await input();
    await saveRoster(context(), args);
    const saved = await stored();
    expect(saved).toMatchObject({
      rosterResolution: sides(),
      verifiedByUserId: admin,
      verificationStatus: VerificationStatus.Verified,
    });
    expect(saved?.modifications).toHaveLength(1);
    expect(saved?.modifications[0]?.audit).toMatchObject({
      referenceIdLock: mid,
      actionUserId: admin,
      changes: {
        roster_resolution: { newValue: sides(), modification: 'set' },
      },
    });
    expect(
      (await pool.query('select * from game_scores where id=$1', [sid])).rows
    ).toEqual(before.rows);
    expect(await rosterIssues(db, [tid])).toEqual([]);
    const queued = await db
      .select()
      .from(schema.jobs)
      .where(eq(schema.jobs.requestedByUserId, admin));
    expect(queued.map((j) => j.queue)).toEqual([JobQueue.TournamentStats]);
    expect(queued[0]?.payload).toMatchObject({ tournamentId: tid });
    await expect(saveRoster(context(), args)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await saveRoster(context(), { ...(await input()), sides: null });
    expect((await stored())?.modifications).toHaveLength(0);
    expect((await rosterIssues(db, [tid])).map((i) => i.matchId)).toEqual([
      mid,
    ]);
    const cleared = await pool.query(
      'SELECT changes FROM match_audits WHERE reference_id=$1 ORDER BY id DESC LIMIT 1',
      [mid]
    );
    expect(cleared.rows[0].changes.roster_resolution.modification).toBe(
      'clear'
    );
  });
  it('rejects joining opponents and changes since the preview', async () => {
    const args = await input();
    await expect(
      saveRoster(context(), {
        ...args,
        sides: [
          [players[0]!, players[2]!],
          [players[1]!, players[3]!],
        ],
      })
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await db
      .update(schema.gameScores)
      .set({ rawScore: 10000 })
      .where(eq(schema.gameScores.id, sid));
    await expect(saveRoster(context(), args)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect((await stored())?.rosterResolution).toBeNull();
  });
  it('excludes unverified scores from a rated result', async () => {
    await db
      .update(schema.gameScores)
      .set({ verificationStatus: VerificationStatus.PreVerified })
      .where(eq(schema.gameScores.id, sid));
    expect((await review()).games).toHaveLength(2);
    await expect(saveRoster(context(), await input())).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });
  it('keeps rejected matches out of the queue and refuses edits', async () => {
    await db.execute(
      sql`UPDATE game_scores SET verification_status=${VerificationStatus.Rejected} WHERE game_id IN(SELECT id FROM games WHERE match_id=${mid})`
    );
    await db
      .update(schema.games)
      .set({ verificationStatus: VerificationStatus.Rejected })
      .where(eq(schema.games.matchId, mid));
    await db
      .update(schema.matches)
      .set({ verificationStatus: VerificationStatus.Rejected })
      .where(eq(schema.matches.id, mid));
    expect(await rosterIssues(db, [tid])).toEqual([]);
    await expect(saveRoster(context(), await input())).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });
  it('returns a saved match to the queue if the active players change', async () => {
    await db
      .update(schema.matches)
      .set({
        verificationStatus: VerificationStatus.PreRejected,
        rejectionReason: MatchRejectionReason.FailedTeamVsConversion,
      })
      .where(eq(schema.matches.id, mid));
    await saveRoster(context(), await input());
    expect(await rosterIssues(db, [tid])).toEqual([]);
    await db
      .update(schema.gameScores)
      .set({ verificationStatus: VerificationStatus.Rejected })
      .where(eq(schema.gameScores.id, sid));
    expect((await rosterIssues(db, [tid])).map((x) => x.matchId)).toEqual([
      mid,
    ]);
    const fresh = await review();
    const updated: RosterSides = [players.slice(0, 2), [players[2]!]];
    expect(fresh.inference?.sides).toEqual(updated);
    expect(fresh.decision).toEqual(sides());
    await saveRoster(context(), {
      matchId: mid,
      revision: fresh.revision,
      sides: updated,
    });
    expect((await stored())?.rosterResolution).toEqual(updated);
    expect(await rosterIssues(db, [tid])).toEqual([]);
  });
  it('prevents joining opponents from a different verified 1v1 match', async () => {
    const [other] = await db
      .insert(schema.matches)
      .values({
        osuId: baseId + 2,
        tournamentId: tid,
        verificationStatus: VerificationStatus.Verified,
      })
      .returning();
    const [g] = await db
      .insert(schema.games)
      .values({
        matchId: other!.id,
        osuId: baseId + 20,
        teamType: TeamType.TeamVs,
        scoringType: 3,
        mods: 0,
        ruleset: Ruleset.Osu,
        verificationStatus: VerificationStatus.Verified,
      })
      .returning();
    await db.insert(schema.gameScores).values(
      players.slice(0, 2).map((playerId, j) => ({
        gameId: g!.id,
        playerId,
        team: j ? Team.Blue : Team.Red,
        verificationStatus: VerificationStatus.Verified,
        rejectionReason: 0,
        placement: j + 1,
        rawScore: 5000 - j * 2000,
        accuracy: 0.97,
        maxCombo: 450,
        grade: 1,
        mods: 0,
        legacyTotalScore: 0,
        pass: true,
        isPerfectCombo: false,
        legacyPerfect: false,
        ruleset: Ruleset.Osu,
      }))
    );
    await expect(saveRoster(context(), await input())).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect((await stored())?.rosterResolution).toBeNull();
    await db
      .update(schema.gameScores)
      .set({ verificationStatus: VerificationStatus.Rejected })
      .where(eq(schema.gameScores.gameId, g!.id));
    await saveRoster(context(), await input());
    expect((await stored())?.rosterResolution).toEqual(sides());
  });
  it('omits a legacy conversion flag when no pair needs an admin', async () => {
    await db
      .delete(schema.matchRosterIssues)
      .where(eq(schema.matchRosterIssues.matchId, mid));
    await db
      .update(schema.matches)
      .set({
        verificationStatus: VerificationStatus.PreRejected,
        rejectionReason:
          MatchRejectionReason.FailedTeamVsConversion |
          MatchRejectionReason.NoValidGames,
      })
      .where(eq(schema.matches.id, mid));
    await db
      .update(schema.games)
      .set({
        verificationStatus: VerificationStatus.PreRejected,
        rejectionReason:
          GameRejectionReason.InvalidTeamType |
          GameRejectionReason.LobbySizeMismatch,
      })
      .where(eq(schema.games.matchId, mid));
    // One real pair, one game with a third participant and one lone score.
    await db.execute(sql`INSERT INTO game_scores(game_id,player_id,team,raw_score,placement,accuracy,max_combo,pass,legacy_perfect,is_perfect_combo,grade,mods,ruleset,legacy_total_score,verification_status,rejection_reason)
    SELECT DISTINCT ON(game_id) game_id,${players[3]},team,3824,3,accuracy,max_combo,pass,legacy_perfect,is_perfect_combo,grade,mods,ruleset,legacy_total_score,verification_status,rejection_reason
    FROM game_scores WHERE game_id IN (SELECT id FROM games WHERE match_id=${mid} AND osu_id=${baseId})`);
    await db.execute(sql`UPDATE game_scores SET verification_status=${VerificationStatus.PreVerified}
      WHERE game_id IN (SELECT id FROM games WHERE match_id=${mid})`);
    await db
      .update(schema.gameScores)
      .set({
        verificationStatus: VerificationStatus.PreRejected,
        rejectionReason: ScoreRejectionReason.ScoreBelowMinimum,
      })
      .where(eq(schema.gameScores.id, sid));
    expect(await rosterIssues(db, [tid])).toEqual([]);
    expect((await review()).games).toHaveLength(1);
    await db
      .update(schema.games)
      .set({ verificationStatus: VerificationStatus.Rejected })
      .where(eq(schema.games.matchId, mid));
    expect(await rosterIssues(db, [tid])).toEqual([]);
  });

  it('offers only passing scores for roster decisions on pre-rejected games', async () => {
    await db
      .delete(schema.matchRosterIssues)
      .where(eq(schema.matchRosterIssues.matchId, mid));
    await db
      .update(schema.matches)
      .set({
        verificationStatus: VerificationStatus.PreRejected,
        rejectionReason: MatchRejectionReason.FailedTeamVsConversion,
      })
      .where(eq(schema.matches.id, mid));
    await db
      .update(schema.games)
      .set({
        verificationStatus: VerificationStatus.PreRejected,
        rejectionReason: GameRejectionReason.FailedTeamVsConversion,
      })
      .where(eq(schema.games.matchId, mid));
    await db.execute(sql`UPDATE game_scores SET verification_status=${VerificationStatus.PreVerified}
      WHERE game_id IN (SELECT id FROM games WHERE match_id=${mid})`);
    await db
      .update(schema.gameScores)
      .set({
        verificationStatus: VerificationStatus.PreRejected,
        rejectionReason: ScoreRejectionReason.RejectedGame,
      })
      .where(eq(schema.gameScores.id, sid));
    expect((await review()).games).toHaveLength(2);
    await db
      .update(schema.gameScores)
      .set({
        verificationStatus: VerificationStatus.PreVerified,
        rejectionReason: 0,
      })
      .where(eq(schema.gameScores.id, sid));
    expect(await rosterIssues(db, [tid])).toMatchObject([
      { matchId: mid, reason: 'checks' },
    ]);
    expect((await review()).games).toHaveLength(3);
    await saveRoster(context(), await input());
    expect((await stored())?.rosterResolution).toEqual(sides());
    expect(await rosterIssues(db, [tid])).toEqual([]);
  });

  it('does not silently drop an unsupported verified game from the preview', async () => {
    await db.execute(
      sql`UPDATE games SET team_type=${TeamType.TagTeamVs} WHERE id=(SELECT game_id FROM game_scores WHERE id=${sid})`
    );
    expect((await review()).games).toHaveLength(3);
    await expect(saveRoster(context(), await input())).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });
  it('honors decisions in other matches of the same tournament', async () => {
    await db.insert(schema.matches).values({
      osuId: baseId + 2,
      tournamentId: tid,
      verificationStatus: VerificationStatus.Verified,
      rosterResolution: [[players[0]!], [players[1]!]],
    });
    await expect(saveRoster(context(), await input())).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect((await stored())?.rosterResolution).toBeNull();
  });
  it('does not override native team assignments', async () => {
    await db
      .delete(schema.matchRosterIssues)
      .where(eq(schema.matchRosterIssues.matchId, mid));
    await db
      .update(schema.games)
      .set({ teamType: TeamType.TeamVs })
      .where(eq(schema.games.matchId, mid));
    await db.execute(
      sql`UPDATE game_scores s SET team=CASE WHEN s.placement=1 THEN ${Team.Red}::int ELSE ${Team.Blue}::int END FROM games g WHERE s.game_id=g.id AND g.match_id=${mid}`
    );
    expect((await review()).supported).toBe(false);
    await expect(saveRoster(context(), await input())).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });
  it('does not override a larger lobby', async () => {
    const args = await input();
    await db
      .update(schema.tournaments)
      .set({ lobbySize: 2 })
      .where(eq(schema.tournaments.id, tid));
    await expect(saveRoster(context(), args)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(await rosterIssues(db, [tid])).toEqual([]);
  });
  it('queues ordinary checks and preserves the previous status for an unverified match', async () => {
    await db
      .update(schema.matches)
      .set({
        verificationStatus: VerificationStatus.PreRejected,
        rejectionReason: MatchRejectionReason.FailedTeamVsConversion,
      })
      .where(eq(schema.matches.id, mid));
    await saveRoster(context(), await input());
    const [job] = await db
      .select()
      .from(schema.jobs)
      .where(eq(schema.jobs.requestedByUserId, admin));
    expect(job).toMatchObject({
      queue: JobQueue.TournamentChecks,
      payload: { tournamentId: tid, overrideVerifiedState: false },
    });
    expect((await stored())?.verificationStatus).toBe(
      VerificationStatus.PreRejected
    );
  });
  it('rejects signed-out and non-admin writers', async () => {
    const args = await input();
    await expect(saveRoster({ db, session: null }, args)).rejects.toMatchObject(
      { code: 'UNAUTHORIZED' }
    );
    await expect(
      saveRoster({ db, session: { dbUser: { id: admin, scopes: [] } } }, args)
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  for (const [label, fault, message] of transactionFaults)
    it('rolls back the decision and audit when ' + label, async () => {
      await expect(
        saveRoster({ ...context(), db: fault(db) }, await input())
      ).rejects.toThrow(message);
      expect((await stored())?.modifications).toHaveLength(0);
      expect(await rosterIssues(db, [tid])).toHaveLength(1);
      expect(
        (
          await db.execute(
            sql`SELECT count(*)::int AS n FROM jobs WHERE tournament_id=${tid}`
          )
        ).rows[0]?.n
      ).toBe(0);
    });
});
