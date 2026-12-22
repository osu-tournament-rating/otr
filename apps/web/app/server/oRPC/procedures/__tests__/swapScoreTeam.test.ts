import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { eq, sql } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { JobQueue } from '@otr/core/jobs';
import { Team, TeamType, VerificationStatus } from '@otr/core/osu';

import { swapScoreTeamAdminHandler } from '../scores/adminProcedures';
import {
  adminSession,
  createTestDb,
  deleteJobs,
  playerIdOfUser,
  removePlayers,
  seedAdminUser,
  seedTournamentTree,
  testDatabaseUrl,
  transactionFaults,
  type SeededTournament,
} from './test-utils';

const osuIdBase = 991_412_000;
const name = 'swap-score-team';

describe.skipIf(!testDatabaseUrl)('swapping a score between teams', () => {
  const { db, pool } = createTestDb(testDatabaseUrl!);
  let admin = 0;
  let tree: SeededTournament;
  let scoreId = 0;

  const cleanup = async () => {
    if (admin) await deleteJobs(db, admin);
    await db
      .delete(schema.tournaments)
      .where(eq(schema.tournaments.name, name));
  };
  const swap = (from: typeof Team.Red | typeof Team.Blue, client = db) =>
    swapScoreTeamAdminHandler({
      input: { id: scoreId, from },
      context: { db: client, session: adminSession(admin) },
    });
  const storedScore = async () =>
    (await db.query.gameScores.findFirst({
      where: eq(schema.gameScores.id, scoreId),
      with: { modifications: { with: { audit: true } } },
    }))!;
  const queuedJobs = async () => {
    const { rows } = await db.execute<{ queue: string; payload: unknown }>(
      sql`SELECT queue, payload FROM jobs WHERE requested_by_user_id = ${admin}`
    );
    return rows;
  };
  const setStatuses = async (tournament: number, match: number) => {
    await db
      .update(schema.tournaments)
      .set({ verificationStatus: tournament })
      .where(eq(schema.tournaments.id, tree.tournamentId));
    await db
      .update(schema.matches)
      .set({ verificationStatus: match })
      .where(eq(schema.matches.id, tree.matchIds[0]!));
  };

  beforeEach(async () => {
    await cleanup();
    admin ||= await seedAdminUser(db, osuIdBase);
    tree = await seedTournamentTree(db, {
      name,
      osuIdBase: osuIdBase + 1,
      matches: 1,
      playerId: await playerIdOfUser(db, admin),
    });
    scoreId = tree.scoreIds[0]!;
    await db
      .update(schema.games)
      .set({ teamType: TeamType.TeamVs })
      .where(eq(schema.games.id, tree.gameIds[0]!));
    await db
      .update(schema.gameScores)
      .set({ team: Team.Blue })
      .where(eq(schema.gameScores.id, scoreId));
    await setStatuses(VerificationStatus.Verified, VerificationStatus.Verified);
  });
  afterAll(async () => {
    await cleanup();
    await removePlayers(db, [osuIdBase]);
    await pool.end();
  });

  it('moves blue to red and back, as a correction by the admin', async () => {
    expect((await swap(Team.Blue)).team).toBe(Team.Red);
    const score = await storedScore();
    expect(score.team).toBe(Team.Red);
    expect(
      score.modifications.map((m) => [m.field, m.audit.actionUserId])
    ).toEqual([['team', admin]]);

    expect((await swap(Team.Red)).team).toBe(Team.Blue);
    expect((await storedScore()).team).toBe(Team.Blue);
  });

  it('keeps the swap when osu! reports the old team again', async () => {
    await swap(Team.Blue);
    // The settings and write a match refetch makes.
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('otr.refetch', 'on', true)`);
      await tx
        .update(schema.gameScores)
        .set({ team: Team.Blue, maxCombo: 77 })
        .where(eq(schema.gameScores.id, scoreId));
    });
    expect(await storedScore()).toMatchObject({ team: Team.Red, maxCombo: 77 });
  });

  it('refuses a swap from a team the score has left', async () => {
    await expect(swap(Team.Red)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await storedScore()).team).toBe(Team.Blue);
    expect(await queuedJobs()).toEqual([]);
  });

  it('refuses a score outside a Team Vs game', async () => {
    await db
      .update(schema.games)
      .set({ teamType: TeamType.HeadToHead })
      .where(eq(schema.games.id, tree.gameIds[0]!));
    await expect(swap(Team.Blue)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect((await storedScore()).team).toBe(Team.Blue);
  });

  it('refuses callers who are not admins', async () => {
    await expect(
      swapScoreTeamAdminHandler({
        input: { id: scoreId, from: Team.Blue },
        context: { db, session: { dbUser: { id: admin, scopes: [] } } },
      })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await storedScore()).team).toBe(Team.Blue);
  });

  const { Verified, PreRejected, Rejected } = VerificationStatus;
  for (const [title, tournament, match, queued, queue] of [
    ['statistics', Verified, Verified, 'stats', JobQueue.TournamentStats],
    ['checks', PreRejected, PreRejected, 'checks', JobQueue.TournamentChecks],
    ['nothing', Verified, Rejected, null, null],
  ] as const) {
    it(`queues ${title} for a tournament at ${tournament} and match at ${match}`, async () => {
      await setStatuses(tournament, match);
      expect((await swap(Team.Blue)).queued).toBe(queued);
      const jobs = await queuedJobs();
      expect(jobs.map((job) => job.queue)).toEqual(queue ? [queue] : []);
      for (const job of jobs)
        expect(job.payload).toMatchObject({ tournamentId: tree.tournamentId });
    });
  }

  for (const [fault, withFault, message] of transactionFaults) {
    it(`saves nothing when ${fault}`, async () => {
      await expect(swap(Team.Blue, withFault(db))).rejects.toThrow(message);
      expect((await storedScore()).team).toBe(Team.Blue);
      expect(await queuedJobs()).toEqual([]);
    });
  }
});
