import { describe, expect, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { tournaments } from '@otr/core/db/schema';
import { enqueueJob, JobQueue, JobStatus } from '@otr/core/jobs';
import {
  Ruleset,
  TournamentRejectionReason,
  VerificationStatus,
} from '@otr/core/osu';
import { previewDatabase, previewRunner } from '../../preview-checks';
import {
  createJobsTestDb,
  jobRows,
  resetJobTables,
  silentLogger,
  testDatabaseUrl,
} from './test-db';

describe('preview checks database', () => {
  const server = 'postgres://worker:p%40ss@otr-dev-db:5432/';
  it('connects only through the preview socket to the matching PR database', () => {
    expect(previewDatabase(server + 'otr_pr_42', '42')).toMatchObject({
      host: '/run/otr-checks',
      port: 5432,
      database: 'otr_pr_42',
      user: 'worker',
      password: 'p@ss',
    });
  });
  it('refuses a missing preview identity or URL', () => {
    expect(() => previewDatabase(server + 'otr_pr_42', undefined)).toThrow();
    expect(() => previewDatabase(undefined, '42')).toThrow();
    expect(() =>
      previewDatabase(server + 'otr_pr_example', 'example')
    ).toThrow();
  });
  it('refuses shared, unrelated and redirected databases', () => {
    for (const name of [
      'otr_dev',
      'postgres',
      'otr_pr_43',
      'otr_pr_42?host=other',
      'otr_pr_42?database=otr_dev',
    ])
      expect(() => previewDatabase(server + name, '42')).toThrow();
  });
});

// CI's checks job supplies the migrated test database.
describe.skipIf(!testDatabaseUrl)('preview checks worker', () => {
  it('checks the requested tournament and leaves fetches, statistics and attributes pending', async () => {
    const { pool, db } = createJobsTestDb(testDatabaseUrl!);
    const runner = previewRunner(db, silentLogger);
    let tournamentId: number | undefined;
    try {
      await resetJobTables(db);
      // Keep this fixture outside the shared tournament identity sequence.
      // Other queue tests use fixed IDs for jobs with no matching tournament.
      const [t] = await db
        .insert(tournaments)
        .overridingSystemValue()
        .values({
          id: 991_314_201,
          name: 'Preview checks test',
          abbreviation: 'Preview',
          ruleset: Ruleset.Osu,
          forumUrl: 'https://osu.ppy.sh/community/forums/topics/991314201',
          lobbySize: 1,
          rankRangeLowerBound: 1,
          verificationStatus: VerificationStatus.None,
        })
        .returning({ id: tournaments.id });
      tournamentId = t!.id;
      await enqueueJob(db, JobQueue.OsuFetch, {
        payload: { type: 'player', osuPlayerId: 123 },
      });
      await enqueueJob(db, JobQueue.OsuTrackFetch, {
        payload: { osuPlayerId: 123 },
      });
      await enqueueJob(db, JobQueue.BeatmapAttributes, {
        payload: { beatmapId: 123, checksum: 'test' },
      });
      await enqueueJob(db, JobQueue.TournamentStats, {
        tournamentId,
        payload: { tournamentId },
      });
      const pending = await jobRows(db);
      expect(pending).toHaveLength(4);
      await enqueueJob(db, JobQueue.TournamentChecks, {
        tournamentId,
        payload: { tournamentId, overrideVerifiedState: false },
      });
      runner.start();
      const deadline = Date.now() + 2500;
      while (
        Date.now() < deadline &&
        !(await jobRows(db)).some(
          (j) =>
            j.queue === JobQueue.TournamentChecks &&
            j.status === JobStatus.Succeeded
        )
      )
        await Bun.sleep(20);
      await runner.stop();
      const jobs = await jobRows(db);
      expect(jobs.filter((j) => j.queue !== JobQueue.TournamentChecks)).toEqual(
        pending
      );
      expect(
        jobs.filter((j) => j.queue === JobQueue.TournamentChecks)
      ).toMatchObject([{ status: JobStatus.Succeeded, attempts: 1 }]);
      expect(
        await db.query.tournaments.findFirst({
          where: eq(tournaments.id, tournamentId),
        })
      ).toMatchObject({
        verificationStatus: VerificationStatus.PreRejected,
        rejectionReason: TournamentRejectionReason.NoVerifiedMatches,
      });
    } finally {
      await runner.stop();
      if (tournamentId !== undefined)
        await db.delete(tournaments).where(eq(tournaments.id, tournamentId));
      await resetJobTables(db);
      await pool.end();
    }
  });
});
