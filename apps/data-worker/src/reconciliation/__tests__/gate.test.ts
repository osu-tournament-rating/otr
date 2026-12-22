import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Pool, type PoolClient } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, inArray, sql } from 'drizzle-orm';
import { JobQueue } from '@otr/core/jobs';
import * as schema from '@otr/core/db/schema';
import {
  RatingAdjustmentType,
  Team,
  TeamType,
  VerificationStatus,
} from '@otr/core/osu';
import { approvedManifest, plan } from '../manifest';
import { SourceCache } from '../source-cache';
import { restore } from '../restore';
import {
  capture,
  correlation,
  validate,
  ratingCheck,
  type Manifest,
} from '../gate';
import { checkResults } from '../results';
import { TournamentStatsCalculator, TournamentStatsService } from '../../stats';
import type { DatabaseClient } from '../../db';
import type { Logger } from '../../logging/logger';
import { dbSchema } from '@otr/core/db';

const url = process.env.SEARCH_TEST_DATABASE_URL;
const base = 990_827_001;
const name = 'native-rollout-test';
const verified = VerificationStatus.Verified;
const logger: Logger = {
  debug() {},
  info() {},
  error() {},
  warn() {},
  child: () => logger,
};
// The checks job supplies a disposable database with the real audit triggers.
describe.skipIf(!url)('native rollout gate', () => {
  const pool = new Pool({ connectionString: url });
  const db = drizzle(pool, { schema: dbSchema });
  let client: PoolClient,
    dir: string,
    cache: SourceCache,
    manifest: Manifest,
    matchId: number,
    tid: number;
  let input: string, snapshot: string, approval: string;
  const cleanup = async () => {
    if (client) client.release();
    if (dir) await rm(dir, { recursive: true, force: true });
    if (manifest) {
      await db
        .delete(schema.jobs)
        .where(eq(schema.jobs.correlationId, correlation(manifest.hash)));
      await db
        .delete(schema.nativeModePublications)
        .where(eq(schema.nativeModePublications.planHash, manifest.hash));
      await db
        .delete(schema.nativeModeRestorations)
        .where(eq(schema.nativeModeRestorations.planHash, manifest.hash));
    }
    await db
      .delete(schema.tournaments)
      .where(eq(schema.tournaments.name, name));
    await db
      .delete(schema.players)
      .where(
        inArray(schema.players.osuId, [base, base + 1, base + 2, base + 3])
      );
  };
  afterAll(async () => {
    await cleanup();
    await pool.end();
  });
  beforeEach(async () => {
    await cleanup();
    client = await pool.connect();
    dir = await mkdtemp(join(tmpdir(), 'rollout-'));
    input = join(dir, 'approved');
    snapshot = join(dir, 'baseline');
    cache = await SourceCache.open([]);
    const [t] = await db
      .insert(schema.tournaments)
      .values({
        name,
        abbreviation: 'NR',
        forumUrl: 'https://osu.ppy.sh/community/forums/topics/' + base,
        rankRangeLowerBound: 1,
        ruleset: 0,
        lobbySize: 1,
        verificationStatus: verified,
      })
      .returning();
    tid = t!.id;
    const [m] = await db
      .insert(schema.matches)
      .values({
        name,
        tournamentId: tid,
        osuId: base,
        verificationStatus: verified,
        startTime: '2026-01-01T00:00:00Z',
      })
      .returning();
    matchId = m!.id;
    const [g] = await db
      .insert(schema.games)
      .values({
        osuId: base,
        matchId,
        ruleset: 0,
        teamType: TeamType.HeadToHead,
        scoringType: 3,
        mods: 0,
        verificationStatus: verified,
      })
      .returning();
    const players = await db
      .insert(schema.players)
      .values(
        [base, base + 1].map((osuId) => ({ username: 'r' + osuId, osuId }))
      )
      .returning();
    await db.insert(schema.gameScores).values(
      players.map((p, i) => ({
        gameId: g!.id,
        playerId: p.id,
        placement: i + 1,
        rawScore: 5000 - i * 2000,
        accuracy: 0.98,
        maxCombo: 240,
        pass: true,
        legacyPerfect: false,
        isPerfectCombo: false,
        grade: 1,
        mods: 0,
        ruleset: 0,
        team: Team.NoTeam,
        legacyTotalScore: 0,
        verificationStatus: verified,
        rejectionReason: 0,
      }))
    );
    const ratings = await db
      .insert(schema.playerRatings)
      .values(
        players.map((p, i) => ({
          playerId: p.id,
          ruleset: 0,
          rating: 1000,
          volatility: 100,
          percentile: 50,
          globalRank: i + 1,
          countryRank: i + 1,
        }))
      )
      .returning();
    await db.insert(schema.ratingAdjustments).values(
      ratings.map((r) => ({
        adjustmentType: RatingAdjustmentType.Match,
        ruleset: 0,
        timestamp: '2026-01-01T00:00:00Z',
        ratingBefore: 1000,
        ratingAfter: 1010,
        volatilityBefore: 100,
        volatilityAfter: 99,
        playerRatingId: r.id,
        playerId: r.playerId,
        matchId,
      }))
    );
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('otr.converting_duels','on',true)`
      );
      await tx
        .update(schema.games)
        .set({ teamType: TeamType.TeamVs })
        .where(eq(schema.games.id, g!.id));
      await tx.execute(
        sql`UPDATE game_scores SET team=placement WHERE game_id=${g!.id}`
      );
    });
    const summary = await plan(client, cache, input, tid);
    manifest = await approvedManifest(input, summary.hash);
    approval = (await capture(client, manifest, snapshot)).snapshot;
  });
  const apply = () => restore(client, cache, input, manifest.hash);
  const publish = () =>
    validate(client, manifest, snapshot, 'publish', approval);
  const jobs = () =>
    db
      .select()
      .from(schema.jobs)
      .where(eq(schema.jobs.correlationId, correlation(manifest.hash)));
  const replan = async () => {
    input = join(dir, 'revision');
    snapshot = join(dir, 'updated');
    const next = await plan(client, cache, input, tid);
    manifest = await approvedManifest(input, next.hash);
    approval = (await capture(client, manifest, snapshot)).snapshot;
  };
  async function anotherMatch(tagged: boolean) {
    const [m] = await db
      .insert(schema.matches)
      .values({
        tournamentId: tid,
        osuId: base + 1,
        verificationStatus: verified,
        startTime: '2026-01-02T00:00:00Z',
      })
      .returning();
    const [game] = await db
      .insert(schema.games)
      .values({
        matchId: m!.id,
        osuId: base + 1,
        scoringType: 3,
        ruleset: 0,
        teamType: tagged ? TeamType.HeadToHead : TeamType.TeamVs,
        mods: 0,
        verificationStatus: verified,
      })
      .returning();
    await db.execute(sql`INSERT INTO game_scores(game_id,player_id,team,raw_score,placement,accuracy,max_combo,pass,legacy_perfect,is_perfect_combo,grade,mods,ruleset,legacy_total_score,verification_status,rejection_reason)
      SELECT ${game!.id},player_id,${tagged ? Team.NoTeam : Team.Blue},raw_score,placement,accuracy,max_combo,pass,legacy_perfect,is_perfect_combo,grade,mods,ruleset,legacy_total_score,verification_status,rejection_reason
      FROM game_scores s WHERE s.game_id IN (SELECT id FROM games WHERE match_id=${matchId})`);
    await db.execute(sql`INSERT INTO rating_adjustments(match_id,player_id,player_rating_id,ruleset,adjustment_type,timestamp,rating_before,rating_after,volatility_before,volatility_after)
       SELECT ${m!.id},player_id,player_rating_id,ruleset,adjustment_type,timestamp+interval '1 day',rating_before,rating_after,volatility_before,volatility_after FROM rating_adjustments WHERE match_id=${matchId}`);
    if (tagged)
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT set_config('otr.converting_duels','on',true)`
        );
        await tx
          .update(schema.games)
          .set({ teamType: TeamType.TeamVs })
          .where(eq(schema.games.id, game!.id));
        await tx.execute(
          sql`UPDATE game_scores SET team=placement WHERE game_id=${game!.id}`
        );
      });
    await replan();
    return m!.id;
  }
  it('validates a rated match when all scoring players changed since the rating run', async () => {
    await apply();
    await publish();
    const replacements = await db
      .insert(schema.players)
      .values(
        [base + 2, base + 3].map((osuId) => ({ osuId, username: 'r' + osuId }))
      )
      .returning();
    await client.query(
      'UPDATE game_scores SET player_id=CASE WHEN placement=1 THEN $1::int ELSE $2::int END WHERE game_id IN (SELECT id FROM games WHERE match_id=$3)',
      [replacements[0]!.id, replacements[1]!.id, matchId]
    );
    const svc = new TournamentStatsService({
      db: db as unknown as DatabaseClient,
      logger,
      calculator: new TournamentStatsCalculator(),
    });
    expect((await svc.processTournamentStats(tid)).status).toBe('processed');
    await db
      .update(schema.jobs)
      .set({ status: 2 })
      .where(eq(schema.jobs.correlationId, correlation(manifest.hash)));
    expect(await checkResults(client, manifest.hash)).toMatchObject({
      duels: 1,
      games: 1,
    });
  });
  it('permits compensation after automatic roster cleanup during the statistics job', async () => {
    const [extra] = await db
      .insert(schema.players)
      .values({ osuId: base + 2, username: 'returning' })
      .returning();
    const [replay] = await db
      .insert(schema.games)
      .values({
        matchId,
        osuId: base + 12,
        scoringType: 3,
        ruleset: 0,
        teamType: TeamType.HeadToHead,
        mods: 0,
        verificationStatus: verified,
      })
      .returning();
    await db.execute(sql`INSERT INTO game_scores(game_id,player_id,team,raw_score,placement,accuracy,max_combo,pass,legacy_perfect,is_perfect_combo,grade,mods,ruleset,legacy_total_score,verification_status,rejection_reason)
      SELECT ${replay!.id},CASE WHEN placement=1 THEN ${extra!.id}::int ELSE player_id END,0,raw_score,placement,accuracy,max_combo,pass,legacy_perfect,is_perfect_combo,grade,mods,ruleset,legacy_total_score,verification_status,rejection_reason
      FROM game_scores s WHERE s.game_id IN (SELECT id FROM games WHERE match_id=${matchId})`);
    await replan();
    await apply();
    const issues = () =>
      db
        .select()
        .from(schema.matchRosterIssues)
        .where(eq(schema.matchRosterIssues.matchId, matchId));
    expect(await issues()).toMatchObject([{ reason: 'restoration' }]);
    expect(await publish()).toMatchObject({ queued: 1 });
    const svc = new TournamentStatsService({
      db: db as unknown as DatabaseClient,
      logger,
      calculator: new TournamentStatsCalculator(),
    });
    expect((await svc.processTournamentStats(tid)).status).toBe('processed');
    expect(await issues()).toEqual([]);
    expect(await publish()).toMatchObject({ queued: 0 });
    expect(
      await restore(client, cache, input, manifest.hash, true)
    ).toMatchObject({ matches: 1, stale: [] });
    expect(
      await validate(client, manifest, snapshot, 'reverted')
    ).toMatchObject({ compensated: 1 });
  });
  it('can check one batch without allowing a partially applied plan to publish', async () => {
    const stale = await anotherMatch(true);
    // An identical write changes the version without changing any field.
    await client.query('UPDATE matches SET name=name WHERE id=$1', [stale]);
    expect(await apply()).toMatchObject({ matches: 1, stale: [stale] });
    expect(await validate(client, manifest, snapshot, 'canary')).toMatchObject({
      matches: 1,
      pending: 1,
    });
    await expect(
      validate(client, manifest, snapshot, 'verify')
    ).rejects.toThrow('Missing');
    await expect(publish()).rejects.toThrow('Missing');
    expect(await jobs()).toEqual([]);
    expect(
      await db
        .select()
        .from(schema.nativeModePublications)
        .where(eq(schema.nativeModePublications.planHash, manifest.hash))
    ).toEqual([]);
  });
  it('flags unresolved native opponents on a fresh migration and defers that tournament', async () => {
    const unresolved = await anotherMatch(false);
    await apply();
    expect(await publish()).toMatchObject({ queued: 0, deferred: [tid] });
    expect(await jobs()).toEqual([]);
    expect(
      await db
        .select()
        .from(schema.matchRosterIssues)
        .where(eq(schema.matchRosterIssues.matchId, unresolved))
    ).toMatchObject([{ matchId: unresolved }]);
  });
  it('catches internally consistent points for the wrong saved sides', async () => {
    const first = await db
      .select()
      .from(schema.players)
      .where(inArray(schema.players.osuId, [base, base + 1]))
      .orderBy(schema.players.osuId);
    const rest = await db
      .insert(schema.players)
      .values(
        [base + 2, base + 3].map((osuId) => ({ osuId, username: 'r' + osuId }))
      )
      .returning();
    const [g] = await db
      .insert(schema.games)
      .values({
        osuId: base + 2,
        matchId,
        ruleset: 0,
        scoringType: 3,
        mods: 0,
        teamType: TeamType.HeadToHead,
        verificationStatus: verified,
      })
      .returning();
    await db.insert(schema.gameScores).values(
      rest.map((p, i) => ({
        playerId: p.id,
        gameId: g!.id,
        placement: i + 1,
        rawScore: 6000 - i * 3000,
        accuracy: 0.98,
        pass: true,
        maxCombo: 50,
        isPerfectCombo: false,
        legacyPerfect: false,
        grade: 1,
        legacyTotalScore: 0,
        mods: 0,
        ruleset: 0,
        team: Team.NoTeam,
        verificationStatus: verified,
        rejectionReason: 0,
      }))
    );
    const [a, b, c, d] = [...first, ...rest].map((p) => p.id) as [
      number,
      number,
      number,
      number,
    ];
    const update = (sides: [number[], number[]]) =>
      db
        .update(schema.matches)
        .set({ rosterResolution: sides })
        .where(eq(schema.matches.id, matchId));
    await update([
      [a, c],
      [b, d],
    ]);
    await replan();
    await apply();
    await publish();
    await update([
      [a, d],
      [b, c],
    ]);
    const svc = new TournamentStatsService({
      db: db as unknown as DatabaseClient,
      logger,
      calculator: new TournamentStatsCalculator(),
    });
    expect((await svc.processTournamentStats(tid)).status).toBe('processed');
    await update([
      [a, c],
      [b, d],
    ]);
    await db
      .update(schema.jobs)
      .set({ status: 2 })
      .where(eq(schema.jobs.correlationId, correlation(manifest.hash)));
    await expect(checkResults(client, manifest.hash)).rejects.toThrow(
      'membership'
    );
  });
  it('refuses incomplete progress, checks the exact source links and publishes statistics once', async () => {
    await expect(publish()).rejects.toThrow('Missing');
    expect(await jobs()).toEqual([]);
    await apply();
    await expect(
      validate(client, manifest, snapshot, 'publish', '0'.repeat(64))
    ).rejects.toThrow('checksum');
    expect(await validate(client, manifest, snapshot, 'canary')).toMatchObject({
      matches: 1,
      games: 1,
      scores: 2,
    });
    expect(await publish()).toMatchObject({ queued: 1 });
    const first = await jobs();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      queue: JobQueue.TournamentStats,
      tournamentId: tid,
      payload: { tournamentId: tid },
    });
    await db.delete(schema.jobs).where(eq(schema.jobs.id, first[0]!.id));
    expect(await publish()).toMatchObject({ queued: 0 });
    expect(await jobs()).toEqual([]);
  });
  it('rolls back the publication receipt when the job cannot be queued', async () => {
    await apply();
    await client.query(
      'CREATE TEMP TABLE jobs (LIKE public.jobs INCLUDING ALL, CONSTRAINT block_job CHECK (false))'
    );
    try {
      await expect(publish()).rejects.toThrow();
    } finally {
      await client.query('DROP TABLE pg_temp.jobs');
    }
    const receipts = await db
      .select()
      .from(schema.nativeModePublications)
      .where(eq(schema.nativeModePublications.planHash, manifest.hash));
    expect(receipts).toEqual([]);
    expect(await publish()).toMatchObject({ queued: 1 });
  });
  it('refuses a success report for a compensated publication', async () => {
    await apply();
    await publish();
    await restore(client, cache, input, manifest.hash, true);
    await expect(checkResults(client, manifest.hash)).rejects.toThrow(
      'compensated'
    );
  });
  it('rejects a corrupted journal instead of publishing partial data', async () => {
    await apply();
    await db
      .update(schema.nativeModeRestorations)
      .set({ audits: [] })
      .where(eq(schema.nativeModeRestorations.matchId, matchId));
    await expect(publish()).rejects.toThrow('restoration');
    expect(await jobs()).toEqual([]);
  });
  it('detects an edit outside the restored matches', async () => {
    await apply();
    await db.insert(schema.tournaments).values({
      name,
      abbreviation: 'elsewhere',
      forumUrl: 'https://osu.ppy.sh/community/forums/topics/' + (base + 2),
      rankRangeLowerBound: 1,
      ruleset: 0,
      lobbySize: 2,
    });
    await expect(publish()).rejects.toThrow('tournaments');
    expect(await jobs()).toEqual([]);
  });
  it('checks a compensation against its original input and refuses publication', async () => {
    await apply();
    await restore(client, cache, input, manifest.hash, true);
    await expect(publish()).rejects.toThrow('compensated');
    expect(
      await validate(client, manifest, snapshot, 'reverted')
    ).toMatchObject({ compensated: 1 });
    await writeFile(snapshot, '{}');
    await expect(
      validate(client, manifest, snapshot, 'reverted')
    ).rejects.toThrow('another plan');
  });
  it('detects a different rating even with identical counts', async () => {
    const file = join(dir, 'ratings');
    await ratingCheck(client, file, true);
    await apply();
    await ratingCheck(client, file);
    await db.execute(
      sql`UPDATE player_ratings SET rating=999 WHERE player_id IN(SELECT id FROM players WHERE osu_id=${base})`
    );
    await expect(ratingCheck(client, file)).rejects.toThrow('current');
  });
  it('checks points, winners, teammates and opponents after the stats job', async () => {
    await apply();
    await publish();
    await expect(checkResults(client, manifest.hash)).rejects.toThrow(
      'unfinished'
    );
    const svc = new TournamentStatsService({
      db: db as unknown as DatabaseClient,
      logger,
      calculator: new TournamentStatsCalculator(),
    });
    expect(await svc.processTournamentStats(tid)).toEqual({
      status: 'processed',
    });
    await db
      .update(schema.jobs)
      .set({ status: 2 })
      .where(eq(schema.jobs.correlationId, correlation(manifest.hash)));
    expect(await checkResults(client, manifest.hash)).toMatchObject({
      tournaments: 1,
      duels: 1,
      games: 1,
    });
    await db
      .update(schema.playerMatchStats)
      .set({ won: true })
      .where(eq(schema.playerMatchStats.matchId, matchId));
    await expect(checkResults(client, manifest.hash)).rejects.toThrow('result');
  });
});
