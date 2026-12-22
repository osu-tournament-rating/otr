import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Pool, type PoolClient } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, inArray, sql } from 'drizzle-orm';
import { dbSchema, mergeMatchesInto } from '@otr/core/db';
import * as schema from '@otr/core/db/schema';
import { Team, TeamType, VerificationStatus } from '@otr/core/osu';
import { SourceCache } from '../source-cache';
import { plan } from '../manifest';
import { restore } from '../restore';

const testDatabaseUrl = process.env.SEARCH_TEST_DATABASE_URL;
const base = 990_274_400;
const name = 'historical-native-mode-test';
const verified = VerificationStatus.Verified;
// The checks job migrates the same tables and audit triggers as production.
describe.skipIf(!testDatabaseUrl)('native mode restoration', () => {
  const pool = new Pool({ connectionString: testDatabaseUrl });
  const db = drizzle(pool);
  let dir = '',
    path = '',
    tournament = 0,
    match = 0,
    game = 0,
    second = 0;
  let client: PoolClient;
  let cache: SourceCache;
  const cleanup = async () => {
    if (client) client.release();
    if (dir) await rm(dir, { recursive: true, force: true });
    if (match)
      await db
        .delete(schema.nativeModeRestorations)
        .where(eq(schema.nativeModeRestorations.matchId, match));
    await db
      .delete(schema.tournaments)
      .where(eq(schema.tournaments.name, name));
    await db
      .delete(schema.players)
      .where(inArray(schema.players.osuId, [base, base + 1, base + 2]));
  };
  beforeEach(async () => {
    await cleanup();
    dir = await mkdtemp(join(tmpdir(), 'otr-restore-'));
    path = join(dir, 'plan.jsonl');
    client = await pool.connect();
    cache = await SourceCache.open([]);
    const ps = await db
      .insert(schema.players)
      .values(
        [base, base + 1, base + 2].map((osuId) => ({
          osuId,
          username: 'p' + osuId,
        }))
      )
      .returning();
    const ts = await db
      .insert(schema.tournaments)
      .values(
        [1, 2].map((lobbySize, i) => ({
          name,
          abbreviation: 'H2H' + i,
          forumUrl: 'https://osu.ppy.sh/community/forums/topics/' + (base + i),
          rankRangeLowerBound: 1,
          ruleset: 0,
          lobbySize,
          verificationStatus: verified,
        }))
      )
      .returning();
    tournament = ts[0]!.id;
    const ms = await db
      .insert(schema.matches)
      .values(
        ts.map((t, i) => ({
          osuId: base + i,
          name,
          tournamentId: t.id,
          verificationStatus: verified,
        }))
      )
      .returning();
    match = ms[0]!.id;
    const games = await db
      .insert(schema.games)
      .values(
        [match, match, ms[1]!.id].map((matchId, i) => ({
          matchId,
          osuId: base + i,
          ruleset: 0,
          scoringType: 3,
          mods: 0,
          teamType: TeamType.HeadToHead,
          verificationStatus: verified,
        }))
      )
      .returning();
    game = games[0]!.id;
    second = games[1]!.id;
    await db.insert(schema.gameScores).values(
      games.flatMap((g, i) =>
        [0, 1].map((j) => ({
          gameId: g.id,
          playerId: ps[i === 1 && j === 0 ? 2 : j]!.id,
          team: Team.NoTeam,
          verificationStatus: verified,
          rejectionReason: 0,
          placement: j + 1,
          rawScore: 6000 - j * 2000,
          accuracy: 0.99,
          maxCombo: 500,
          grade: 1,
          mods: 0,
          legacyTotalScore: 0,
          pass: true,
          isPerfectCombo: false,
          legacyPerfect: false,
          ruleset: 0,
        }))
      )
    );
    await db.transaction(async (tx) => {
      // Use the actual conversion tag from the worker retired in #1311.
      await tx.execute(
        sql`SELECT set_config('otr.converting_duels','on',true)`
      );
      await tx
        .update(schema.games)
        .set({ teamType: TeamType.TeamVs })
        .where(
          inArray(
            schema.games.id,
            games.map((g) => g.id)
          )
        );
      for (const [index, team] of [Team.Blue, Team.Red].entries()) {
        await tx
          .update(schema.gameScores)
          .set({ team })
          .where(
            inArray(
              schema.gameScores.id,
              (
                await tx
                  .select()
                  .from(schema.gameScores)
                  .where(
                    inArray(
                      schema.gameScores.gameId,
                      games.map((g) => g.id)
                    )
                  )
              )
                .filter((s) => s.placement === index + 1)
                .map((s) => s.id)
            )
          );
      }
    });
  });
  afterAll(async () => {
    await cleanup();
    await pool.end();
  });
  const state = async () =>
    (
      await client.query(
        'SELECT g.id,g.team_type,m.verification_status AS match_status,g.verification_status AS status,s.id score,s.team,s.raw_score,s.placement,s.verification_status score_status FROM matches m JOIN games g ON g.match_id=m.id JOIN game_scores s ON s.game_id=g.id WHERE m.id=$1 ORDER BY s.id',
        [match]
      )
    ).rows;
  const journal = async () =>
    db
      .select()
      .from(schema.nativeModeRestorations)
      .where(eq(schema.nativeModeRestorations.matchId, match));
  const run = (hash: string, undo = false) =>
    restore(client, cache, path, hash, undo);
  it('plans without writes, restores once and compensates through distinct audit events', async () => {
    const before = await state();
    const links = async () =>
      (
        await client.query(
          `select 'mode' field,x.object_id,x.audit_id from game_sources x join games g on x.object_id=g.id where g.match_id=$1 and field='team_type' union all select 'side',y.object_id,y.audit_id from game_score_sources y join game_scores s on y.object_id=s.id join games g on s.game_id=g.id where g.match_id=$1 and field='team' order by 1,2`,
          [match]
        )
      ).rows;
    const originals = await links();
    expect(originals).toHaveLength(6);
    const summary = await plan(client, cache, path);
    expect(summary).toMatchObject({
      games: 2,
      scores: 4,
      byEvidence: { event: 2 },
      issues: [match],
    });
    expect(await state()).toEqual(before);
    expect(await journal()).toEqual([]);
    expect(await run(summary.hash)).toMatchObject({
      matches: 1,
      games: 2,
      scores: 4,
      stale: [],
    });
    expect(await state()).toEqual(
      before.map((row) => ({ ...row, team_type: 0, team: 0 }))
    );
    expect(
      await db
        .select()
        .from(schema.matchRosterIssues)
        .where(eq(schema.matchRosterIssues.matchId, match))
    ).toHaveLength(1);
    expect(await links()).toEqual([]);
    const [proof] = await journal();
    expect(proof!.audits).toHaveLength(2);
    const check = async (event: number) => {
      const r = await client.query(
        `select reference_id, action_user_id, id from game_audits where reference_id=any($1::int[]) and event_id=$2 order by reference_id`,
        [[game, second], event]
      );
      expect(r.rows.map((row) => row.reference_id)).toEqual([game, second]);
      expect(r.rows.map((row) => row.action_user_id)).toEqual([null, null]);
      const scores = await client.query(
        'select id from game_score_audits where reference_id=any($1::int[]) and event_id=$2 order by reference_id',
        [before.map((row) => row.score), event]
      );
      expect(scores.rows).toHaveLength(4);
      return {
        games: r.rows.map((row) => row.id),
        scores: scores.rows.map((row) => row.id),
      };
    };
    const refs = await check(proof!.eventId);
    expect(proof!.audits.map((a) => a.audit)).toEqual(refs.games);
    expect(proof!.audits.flatMap((a) => a.scores)).toEqual(refs.scores);
    expect(await run(summary.hash)).toMatchObject({ games: 0, skipped: 1 });
    expect(await run(summary.hash, true)).toMatchObject({
      games: 2,
      scores: 4,
    });
    const [reverted] = await journal();
    expect(reverted!.rollbackEventId).not.toBe(proof!.eventId);
    await check(reverted!.rollbackEventId!);
    expect(await links()).toEqual(originals);
    const [parent] = await db
      .insert(schema.matches)
      .values({
        osuId: base + 100,
        tournamentId: tournament,
        verificationStatus: verified,
      })
      .returning();
    await db
      .update(schema.games)
      .set({ matchId: parent!.id })
      .where(eq(schema.games.matchId, match));
    const future = await plan(
      client,
      cache,
      join(dir, 'after.jsonl'),
      tournament
    );
    expect(future.games).toBe(0);
    await db
      .update(schema.games)
      .set({ matchId: match })
      .where(eq(schema.games.matchId, parent!.id));
    expect(await state()).toEqual(before);
    expect(
      await db
        .select()
        .from(schema.matchRosterIssues)
        .where(eq(schema.matchRosterIssues.matchId, match))
    ).toEqual([]);
    expect(await run(summary.hash, true)).toMatchObject({
      games: 0,
      skipped: 1,
    });
    expect(await run(summary.hash)).toMatchObject({ games: 0, skipped: 1 });
  });
  const addRefetchedGame = async (sourceMatch: number) => {
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('otr.converting_duels','on',true)`
      );
      await tx
        .update(schema.matches)
        .set({ dataFetchStatus: 2 })
        .where(eq(schema.matches.id, sourceMatch));
      const [g] = await tx
        .insert(schema.games)
        .values({
          matchId: sourceMatch,
          osuId: base + 10,
          scoringType: 3,
          mods: 0,
          ruleset: 0,
          teamType: 0,
          verificationStatus: verified,
        })
        .returning();
      await tx.execute(
        sql`INSERT INTO game_scores(game_id,player_id,team,raw_score,placement,accuracy,max_combo,pass,legacy_perfect,is_perfect_combo,grade,mods,ruleset,legacy_total_score,verification_status,rejection_reason) SELECT ${g!.id},player_id,0,raw_score,placement,accuracy,max_combo,pass,legacy_perfect,is_perfect_combo,grade,mods,ruleset,legacy_total_score,verification_status,rejection_reason FROM game_scores WHERE game_id=${game}`
      );
      await tx
        .update(schema.games)
        .set({ teamType: 2 })
        .where(eq(schema.games.id, g!.id));
      await tx.execute(
        sql`UPDATE game_scores SET team=placement WHERE game_id=${g!.id}`
      );
    });
  };
  it('refuses an otherwise convincing conversion written during an osu! refetch', async () => {
    await addRefetchedGame(match);
    const r = await plan(client, cache, path, tournament);
    expect(r.unchanged).toMatchObject({ fetch: 1 });
    expect(r.games).toBe(2);
  });
  for (const tracked of [true, false]) {
    it(
      'retains refetch evidence after ' +
        (tracked ? 'a match merge' : 'an older game move'),
      async () => {
        const [child] = await db
          .insert(schema.matches)
          .values({
            osuId: base + 11,
            name,
            tournamentId: tournament,
            verificationStatus: verified,
          })
          .returning();
        await addRefetchedGame(child!.id);
        if (tracked) {
          await drizzle(pool, { schema: dbSchema }).transaction((tx) =>
            mergeMatchesInto(tx, match, [child!])
          );
        } else {
          // Older mergers have only the game move and the deleted child's audits.
          await db
            .update(schema.games)
            .set({ matchId: match })
            .where(eq(schema.games.matchId, child!.id));
          await db
            .delete(schema.matches)
            .where(eq(schema.matches.id, child!.id));
        }
        const summary = await plan(client, cache, path, tournament);
        expect(summary.unchanged).toMatchObject({ fetch: 1 });
        expect(summary.games).toBe(2);
        await run(summary.hash);
        expect(
          (
            await client.query(
              'SELECT g.team_type, s.team from games g join game_scores s on s.game_id=g.id where g.match_id=$1 and g.osu_id=$2 order by s.placement',
              [match, base + 10]
            )
          ).rows
        ).toEqual([
          { team_type: TeamType.TeamVs, team: Team.Blue },
          { team_type: TeamType.TeamVs, team: Team.Red },
        ]);
      }
    );
  }
  it('rejects changed files, and skips a changed match including all its unchanged games', async () => {
    const { hash } = await plan(client, cache, path, tournament);
    const text = await readFile(path, 'utf8');
    await writeFile(path, text + ' ');
    await expect(run(hash)).rejects.toThrow('checksum');
    await writeFile(path, text);
    await client.query(
      'UPDATE game_scores SET raw_score=8000 WHERE game_id=$1',
      [second]
    );
    const before = await state();
    expect(await run(hash)).toMatchObject({ stale: [match], games: 0 });
    expect(await state()).toEqual(before);
    expect(await journal()).toEqual([]);
  });
  it('leaves later score edits in place on rollback', async () => {
    const { hash } = await plan(client, cache, path, tournament);
    await run(hash);
    await client.query(
      'UPDATE game_scores SET raw_score=23000 WHERE game_id=$1',
      [second]
    );
    const after = await state();
    expect(await run(hash, true)).toMatchObject({ stale: [match], games: 0 });
    expect(await state()).toEqual(after);
    expect((await journal())[0]!.rollbackEventId).toBeNull();
  });
  it('rolls back scores, audits and the roster issue if the journal insert fails', async () => {
    const { hash } = await plan(client, cache, path, tournament);
    const before = await state();
    const audits = async () =>
      (
        await client.query(
          'select id from game_audits where reference_id=$1 order by id',
          [game]
        )
      ).rows;
    const previous = await audits();
    await client.query(
      'CREATE TEMP TABLE native_mode_restorations (LIKE public.native_mode_restorations INCLUDING ALL, CONSTRAINT reject_batch CHECK (false))'
    );
    try {
      await expect(run(hash)).rejects.toThrow('reject_batch');
    } finally {
      await client.query('DROP TABLE pg_temp.native_mode_restorations');
    }
    expect(await state()).toEqual(before);
    expect(await audits()).toEqual(previous);
    expect(
      await db
        .select()
        .from(schema.matchRosterIssues)
        .where(eq(schema.matchRosterIssues.matchId, match))
    ).toEqual([]);
  });
});
