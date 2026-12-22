import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { TournamentStatsCalculator } from '../tournament-stats-calculator';
import { TournamentStatsService } from '../tournament-stats-service';
import type { StatsCalculationFailure, StatsTournament } from '../types';
import {
  RatingAdjustmentType,
  Ruleset,
  Team,
  TeamType,
  VerificationStatus,
} from '@otr/core/osu';
import * as schema from '@otr/core/db/schema';
import { dbSchema } from '@otr/core/db';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import type { DatabaseClient } from '../../db';
import type { Logger } from '../../logging/logger';

const noopLogger: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  child: () => noopLogger,
};

const resolveTableName = (table: unknown) => {
  if (table === (schema.gameRosters as unknown)) {
    return 'game_rosters';
  }
  if (table === (schema.matchRosters as unknown)) {
    return 'match_rosters';
  }
  if (table === (schema.playerMatchStats as unknown)) {
    return 'player_match_stats';
  }
  if (table === (schema.playerTournamentStats as unknown)) {
    return 'player_tournament_stats';
  }
  return 'unknown';
};

class StubDeleteBuilder {
  constructor(
    private readonly tableName: string,
    private readonly tx: StubTransaction
  ) {}

  async where() {
    this.tx.deletes.push(this.tableName);
  }
}

class StubInsertBuilder {
  constructor(
    private readonly tableName: string,
    private readonly tx: StubTransaction
  ) {}

  async values(values: unknown[]) {
    this.tx.inserts.push({ table: this.tableName, values });
  }
}

class StubTransaction {
  public deletes: string[] = [];
  public inserts: Array<{ table: string; values: unknown[] }> = [];

  delete(table: { tableName?: string }) {
    return new StubDeleteBuilder(resolveTableName(table), this);
  }

  insert(table: { tableName?: string }) {
    return new StubInsertBuilder(resolveTableName(table), this);
  }
}

class StubDatabase {
  public transactions: StubTransaction[] = [];
  constructor(private readonly tournamentRow: unknown) {}

  query = {
    tournaments: {
      findFirst: async () => this.tournamentRow,
    },
  } as const;

  async transaction<T>(callback: (tx: StubTransaction) => Promise<T>) {
    const tx = new StubTransaction();
    this.transactions.push(tx);
    return callback(tx);
  }
}

const toDrizzleTournamentRow = (tournament: StatsTournament) => ({
  id: tournament.id,
  lobbySize: tournament.lobbySize,
  verificationStatus: tournament.verificationStatus,
  matches: tournament.matches.map((match) => ({
    id: match.id,
    verificationStatus: match.verificationStatus,
    games: match.games.map((game) => ({
      id: game.id,
      matchId: game.matchId,
      teamType: game.teamType,
      verificationStatus: game.verificationStatus,
      gameScores: game.scores.map((score) => ({
        id: score.id,
        gameId: score.gameId,
        playerId: score.playerId,
        score: score.score,
        placement: score.placement,
        accuracy: score.accuracy,
        statMeh: score.statMeh,
        statOk: score.statOk,
        statGreat: score.statGreat,
        statMiss: score.statMiss,
        statGood: score.statGood,
        statPerfect: score.statPerfect,
        team: score.team,
        ruleset: score.ruleset,
        verificationStatus: score.verificationStatus,
      })),
      gameRosters: game.rosters.map((roster) => ({
        id: roster.id,
        team: roster.team,
        roster: roster.roster,
        score: roster.score,
        gameId: roster.gameId,
      })),
    })),
    matchRosters: [],
    ratingAdjustments: match.playerRatingAdjustments.map((adjustment) => ({
      id: adjustment.id,
      playerId: adjustment.playerId,
      ratingBefore: adjustment.ratingBefore,
      ratingAfter: adjustment.ratingAfter,
    })),
  })),
});

const createVerifiedTournament = (): StatsTournament => ({
  lobbySize: 2,
  id: 1,
  verificationStatus: VerificationStatus.Verified,
  matches: [
    {
      id: 10,
      verificationStatus: VerificationStatus.Verified,
      games: [
        {
          id: 100,
          matchId: 10,
          teamType: TeamType.TeamVs,
          verificationStatus: VerificationStatus.Verified,
          rosters: [],
          scores: [
            {
              id: 1,
              gameId: 100,
              playerId: 1,
              score: 100_000,
              placement: 1,
              accuracy: 100.0,
              statMeh: 0,
              statOk: 0,
              statGreat: 300,
              statMiss: 0,
              statGood: null,
              statPerfect: null,
              team: Team.Red,
              ruleset: Ruleset.Osu,
              verificationStatus: VerificationStatus.Verified,
            },
            {
              id: 2,
              gameId: 100,
              playerId: 2,
              score: 95_000,
              placement: 2,
              accuracy: 100.0,
              statMeh: 0,
              statOk: 0,
              statGreat: 300,
              statMiss: 0,
              statGood: null,
              statPerfect: null,
              team: Team.Red,
              ruleset: Ruleset.Osu,
              verificationStatus: VerificationStatus.Verified,
            },
            {
              id: 3,
              gameId: 100,
              playerId: 3,
              score: 90_000,
              placement: 3,
              accuracy: 100.0,
              statMeh: 0,
              statOk: 0,
              statGreat: 300,
              statMiss: 0,
              statGood: null,
              statPerfect: null,
              team: Team.Blue,
              ruleset: Ruleset.Osu,
              verificationStatus: VerificationStatus.Verified,
            },
            {
              id: 4,
              gameId: 100,
              playerId: 4,
              score: 85_000,
              placement: 4,
              accuracy: 100.0,
              statMeh: 0,
              statOk: 0,
              statGreat: 300,
              statMiss: 0,
              statGood: null,
              statPerfect: null,
              team: Team.Blue,
              ruleset: Ruleset.Osu,
              verificationStatus: VerificationStatus.Verified,
            },
          ],
        },
      ],
      playerRatingAdjustments: [
        { id: 1000, playerId: 1, ratingBefore: 1000, ratingAfter: 1010 },
        { id: 1001, playerId: 2, ratingBefore: 1000, ratingAfter: 1005 },
        { id: 1002, playerId: 3, ratingBefore: 1000, ratingAfter: 995 },
        { id: 1003, playerId: 4, ratingBefore: 1000, ratingAfter: 990 },
      ],
    },
  ],
});

describe('TournamentStatsService', () => {
  it('persists calculator results and logs success', async () => {
    const calculator = new TournamentStatsCalculator();
    const tournament = createVerifiedTournament();
    const db = new StubDatabase(toDrizzleTournamentRow(tournament));

    const service = new TournamentStatsService({
      db: db as unknown as DatabaseClient,
      logger: noopLogger,
      calculator,
    });

    const outcome = await service.processTournamentStats(tournament.id);
    expect(outcome).toEqual({ status: 'processed' });

    expect(db.transactions).toHaveLength(1);
    const [tx] = db.transactions;
    expect(tx.deletes).toEqual(
      expect.arrayContaining([
        'game_rosters',
        'match_rosters',
        'player_match_stats',
        'player_tournament_stats',
      ])
    );

    const matchStatsInsert = tx.inserts.find(
      (insert) => insert.table === 'player_match_stats'
    );
    expect(matchStatsInsert).toBeDefined();
    expect(matchStatsInsert?.values).toHaveLength(4);

    const tournamentStatsInsert = tx.inserts.find(
      (insert) => insert.table === 'player_tournament_stats'
    );
    expect(tournamentStatsInsert).toBeDefined();
    expect(tournamentStatsInsert?.values).toHaveLength(4);
  });

  it('skips a missing tournament', async () => {
    const calculator = new TournamentStatsCalculator();
    const db = new StubDatabase(null);

    const service = new TournamentStatsService({
      db: db as unknown as DatabaseClient,
      logger: noopLogger,
      calculator,
    });

    const outcome = await service.processTournamentStats(999);
    expect(outcome.status).toBe('skipped');
    expect(db.transactions).toHaveLength(0);
  });

  it('reports a failure when the calculator fails', async () => {
    const failingCalculator = {
      calculateAllStatistics(): StatsCalculationFailure {
        return { success: false, errorMessage: 'boom' };
      },
    } as unknown as TournamentStatsCalculator;

    const tournament = createVerifiedTournament();
    const db = new StubDatabase(toDrizzleTournamentRow(tournament));

    const service = new TournamentStatsService({
      db: db as unknown as DatabaseClient,
      logger: noopLogger,
      calculator: failingCalculator,
    });

    const outcome = await service.processTournamentStats(tournament.id);
    expect(outcome).toEqual({
      status: 'failed',
      reason: 'Calculating statistics failed: boom',
    });
    expect(db.transactions).toHaveLength(0);
  });
});

// Set by the `checks` job in .github/workflows/ci.yml.
const testDatabaseUrl = process.env.SEARCH_TEST_DATABASE_URL;

const SEED_OSU_ID = 990_000_300;
const SEED_NAME = 'tournament-stats-service-test';

describe.skipIf(!testDatabaseUrl)('TournamentStatsService database', () => {
  const pool = new Pool({ connectionString: testDatabaseUrl });
  const db = drizzle(pool, { schema: dbSchema }) as unknown as DatabaseClient;
  const seedOsuIds = [SEED_OSU_ID, SEED_OSU_ID + 1];

  const removeSeed = async () => {
    await db
      .delete(schema.tournaments)
      .where(eq(schema.tournaments.name, SEED_NAME));
    await db
      .delete(schema.players)
      .where(inArray(schema.players.osuId, seedOsuIds));
  };

  // Share the immutable tournament. Reset its matches and participants for
  // every case, without allocating another tournament ID in the shared DB.
  let tournament: { id: number };
  beforeAll(async () => {
    await removeSeed();
    const [fixture] = await db
      .insert(schema.tournaments)
      .values({
        name: SEED_NAME,
        abbreviation: 'TSS',
        forumUrl: `https://osu.ppy.sh/community/forums/topics/${SEED_OSU_ID}`,
        rankRangeLowerBound: 1,
        ruleset: Ruleset.Osu,
        lobbySize: 1,
        verificationStatus: VerificationStatus.Verified,
      })
      .returning({ id: schema.tournaments.id });

    tournament = fixture!;
  });
  beforeEach(async () => {
    await db
      .delete(schema.matches)
      .where(eq(schema.matches.tournamentId, tournament.id));
    await db
      .delete(schema.players)
      .where(inArray(schema.players.osuId, seedOsuIds));
  });
  afterAll(async () => {
    await removeSeed();
    await pool.end();
  });

  const verifiedScore = (gameId: number, playerId: number, team: Team) => ({
    rawScore: team === Team.Red ? 600_000 : 400_000,
    placement: team === Team.Red ? 1 : 2,
    accuracy: 0.95,
    maxCombo: 100,
    pass: true,
    isPerfectCombo: false,
    legacyPerfect: false,
    grade: 2,
    mods: 0,
    team,
    ruleset: Ruleset.Osu,
    verificationStatus: VerificationStatus.Verified,
    rejectionReason: 0,
    legacyTotalScore: 0,
    gameId,
    playerId,
  });

  const seedDuelMatches = async () => {
    const players = await db
      .insert(schema.players)
      .values(seedOsuIds.map((osuId) => ({ osuId, username: 'queue' + osuId })))
      .returning();
    const matches = await db
      .insert(schema.matches)
      .values(
        seedOsuIds.map((osuId) => ({
          osuId,
          tournamentId: tournament.id,
          verificationStatus: VerificationStatus.Verified,
        }))
      )
      .returning();
    const games = await db
      .insert(schema.games)
      .values(
        matches.map((m, i) => ({
          osuId: seedOsuIds[i]!,
          ruleset: Ruleset.Osu,
          scoringType: 3,
          teamType: TeamType.TeamVs,
          mods: 0,
          matchId: m.id,
          verificationStatus: VerificationStatus.Verified,
        }))
      )
      .returning();
    await db
      .insert(schema.gameScores)
      .values(
        games.flatMap((g) =>
          players.map((p) => verifiedScore(g.id, p.id, Team.Blue))
        )
      );
    const ratings = await db
      .insert(schema.playerRatings)
      .values(
        players.map((p) => ({
          playerId: p.id,
          ruleset: Ruleset.Osu,
          rating: 1000,
          volatility: 100,
          percentile: 50,
          globalRank: 1,
          countryRank: 1,
        }))
      )
      .returning();
    await db.insert(schema.ratingAdjustments).values(
      matches.flatMap((m, i) =>
        ratings.map((r) => ({
          adjustmentType: RatingAdjustmentType.Match,
          ruleset: Ruleset.Osu,
          timestamp: '2026-01-0' + (i + 1) + 'T00:00:00Z',
          ratingBefore: 1000,
          ratingAfter: 1010,
          volatilityBefore: 100,
          volatilityAfter: 99,
          playerRatingId: r.id,
          playerId: r.playerId,
          matchId: m.id,
        }))
      )
    );
    await db.insert(schema.matchRosters).values({
      matchId: matches[0]!.id,
      team: Team.Red,
      roster: [players[0]!.id],
      score: 1,
    });
    const service = new TournamentStatsService({
      db,
      logger: noopLogger,
      calculator: new TournamentStatsCalculator(),
    });
    const ids = matches.map((m) => m.id);
    return { players, ids, service };
  };

  it('rejects a stale calculation when a score changes in another match', async () => {
    const { players, ids } = await seedDuelMatches();
    await db
      .update(schema.matches)
      .set({ rosterResolution: [[players[0]!.id], [players[1]!.id]] })
      .where(inArray(schema.matches.id, ids));
    const admin = await pool.connect();
    const worker = await pool.connect();
    try {
      const pid = (await worker.query('SELECT pg_backend_pid() AS pid')).rows[0]
        .pid;
      const service = new TournamentStatsService({
        db: drizzle(worker, { schema: dbSchema }) as unknown as DatabaseClient,
        logger: noopLogger,
        calculator: new TournamentStatsCalculator(),
      });
      await admin.query('BEGIN');
      await admin.query('SELECT id FROM tournaments WHERE id=$1 FOR UPDATE', [
        tournament.id,
      ]);
      const writing = service.processTournamentStats(tournament.id);
      try {
        const deadline = Date.now() + 3000;
        while (
          !(
            await admin.query(
              'SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS waiting',
              [pid]
            )
          ).rows[0].waiting
        ) {
          if (Date.now() > deadline)
            throw new Error('Statistics did not wait for the tournament');
        }
        await admin.query(
          'UPDATE game_scores SET raw_score=raw_score+100 WHERE game_id IN(SELECT id FROM games WHERE match_id=$1)',
          [ids[1]]
        );
        await admin.query('COMMIT');
        await expect(writing).rejects.toThrow('Scores changed');
        const previous = await db
          .select()
          .from(schema.matchRosters)
          .where(inArray(schema.matchRosters.matchId, ids));
        expect(previous).toHaveLength(1);
        expect(previous[0]!.team).toBe(Team.Red);
      } finally {
        await admin.query('ROLLBACK');
      }
    } finally {
      worker.release();
      admin.release();
    }
  });
  it('lets a roster save finish locking its match while statistics wait for the tournament', async () => {
    const { players, ids } = await seedDuelMatches();
    await db
      .update(schema.matches)
      .set({ rosterResolution: [[players[0]!.id], [players[1]!.id]] })
      .where(inArray(schema.matches.id, ids));
    const admin = await pool.connect();
    const worker = await pool.connect();
    try {
      const pid = (await worker.query('SELECT pg_backend_pid() AS pid')).rows[0]
        .pid;
      const service = new TournamentStatsService({
        db: drizzle(worker, { schema: dbSchema }) as unknown as DatabaseClient,
        logger: noopLogger,
        calculator: new TournamentStatsCalculator(),
      });
      await admin.query('BEGIN');
      await admin.query('SELECT id FROM tournaments WHERE id=$1 FOR UPDATE', [
        tournament.id,
      ]);
      const writing = service.processTournamentStats(tournament.id);
      try {
        const deadline = Date.now() + 3000;
        while (
          !(
            await admin.query(
              'SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS waiting',
              [pid]
            )
          ).rows[0].waiting
        ) {
          if (Date.now() > deadline)
            throw new Error('Statistics did not wait for the tournament');
        }
        const locked = await admin.query(
          'SELECT id FROM matches WHERE tournament_id=$1 FOR UPDATE NOWAIT',
          [tournament.id]
        );
        expect(locked.rowCount).toBe(2);
      } finally {
        await admin.query('ROLLBACK');
        expect(await writing).toEqual({ status: 'processed' });
      }
    } finally {
      worker.release();
      admin.release();
    }
  });

  for (const reason of ['merge', 'cleared'])
    it(
      'preserves previous results when an admin hold remains after ' + reason,
      async () => {
        const { ids, service } = await seedDuelMatches();
        // A neutral pair is clear, but a human must release this explicit hold.
        await db
          .update(schema.games)
          .set({ teamType: TeamType.HeadToHead })
          .where(inArray(schema.games.matchId, ids));
        await db
          .insert(schema.matchRosterIssues)
          .values({ matchId: ids[0]!, reason });
        const previous = await db
          .select()
          .from(schema.matchRosters)
          .where(inArray(schema.matchRosters.matchId, ids));
        expect(previous).toHaveLength(1);
        expect(
          (await service.processTournamentStats(tournament.id)).status
        ).toBe('skipped');
        expect(
          await db
            .select()
            .from(schema.matchRosters)
            .where(inArray(schema.matchRosters.matchId, ids))
        ).toEqual(previous);
        await db
          .delete(schema.matchRosterIssues)
          .where(eq(schema.matchRosterIssues.matchId, ids[0]!));
        expect(
          (await service.processTournamentStats(tournament.id)).status
        ).toBe('processed');
      }
    );
  it('returns only the remaining uncertain match to admins after a partial resolution', async () => {
    const { ids, players, service } = await seedDuelMatches();
    await service.processTournamentStats(tournament.id);
    await db
      .update(schema.matches)
      .set({ rosterResolution: [[players[0]!.id], [players[1]!.id]] })
      .where(eq(schema.matches.id, ids[0]!));
    expect((await service.processTournamentStats(tournament.id)).status).toBe(
      'skipped'
    );
    expect(
      await db
        .select({ matchId: schema.matchRosterIssues.matchId })
        .from(schema.matchRosterIssues)
        .where(inArray(schema.matchRosterIssues.matchId, ids))
    ).toEqual([{ matchId: ids[1] }]);
  });
  it('queues every ambiguous rated match and keeps previous results until all are resolved', async () => {
    const { players, ids, service } = await seedDuelMatches();
    const queued = async () =>
      db
        .select({ matchId: schema.matchRosterIssues.matchId })
        .from(schema.matchRosterIssues)
        .where(inArray(schema.matchRosterIssues.matchId, ids))
        .orderBy(schema.matchRosterIssues.matchId);
    const stored = async () =>
      db
        .select()
        .from(schema.matchRosters)
        .where(inArray(schema.matchRosters.matchId, ids));
    const previous = await stored();
    expect(await service.processTournamentStats(tournament.id)).toMatchObject({
      status: 'skipped',
      reason: expect.stringContaining('roster'),
    });
    expect(await queued()).toEqual(ids.map((matchId) => ({ matchId })));
    expect(await stored()).toEqual(previous);
    await db
      .update(schema.matches)
      .set({ rosterResolution: [[players[0]!.id], [players[1]!.id]] })
      .where(inArray(schema.matches.id, ids));
    expect((await service.processTournamentStats(tournament.id)).status).toBe(
      'processed'
    );
    expect(await queued()).toEqual([]);
    expect(await stored()).toHaveLength(4);
  });
  it('clears the rosters and stats left on a match it skips', async () => {
    const [red, blue] = await db
      .insert(schema.players)
      .values(
        seedOsuIds.map((osuId) => ({ osuId, username: `stats-${osuId}` }))
      )
      .returning({ id: schema.players.id });
    const [rated, emptied] = await db
      .insert(schema.matches)
      .values(
        seedOsuIds.map((osuId) => ({
          osuId,
          tournamentId: tournament.id,
          verificationStatus: VerificationStatus.Verified,
        }))
      )
      .returning({ id: schema.matches.id });
    const [ratedGame, emptiedGame] = await db
      .insert(schema.games)
      .values(
        [rated!, emptied!].map((match, index) => ({
          osuId: SEED_OSU_ID + index,
          ruleset: Ruleset.Osu,
          scoringType: 3,
          teamType: 2,
          mods: 0,
          matchId: match.id,
          verificationStatus: VerificationStatus.Verified,
        }))
      )
      .returning({ id: schema.games.id });

    await db
      .insert(schema.gameScores)
      .values([
        verifiedScore(ratedGame!.id, red!.id, Team.Red),
        verifiedScore(ratedGame!.id, blue!.id, Team.Blue),
      ]);
    const ratings = await db
      .insert(schema.playerRatings)
      .values(
        [red!, blue!].map((player) => ({
          playerId: player.id,
          ruleset: Ruleset.Osu,
          rating: 1000,
          volatility: 100,
          percentile: 50,
          globalRank: 1,
          countryRank: 1,
        }))
      )
      .returning({
        id: schema.playerRatings.id,
        playerId: schema.playerRatings.playerId,
      });
    await db.insert(schema.ratingAdjustments).values(
      ratings.map((rating) => ({
        adjustmentType: RatingAdjustmentType.Match,
        ruleset: Ruleset.Osu,
        timestamp: '2026-01-01T00:00:00Z',
        ratingBefore: 1000,
        ratingAfter: 1010,
        volatilityBefore: 100,
        volatilityAfter: 99,
        playerRatingId: rating.id,
        playerId: rating.playerId,
        matchId: rated!.id,
      }))
    );

    // Rows built while the emptied match's game still had scores
    await db.insert(schema.gameRosters).values({
      gameId: emptiedGame!.id,
      team: Team.Red,
      roster: [red!.id],
      score: 600_000,
    });
    await db.insert(schema.matchRosters).values({
      matchId: emptied!.id,
      team: Team.Red,
      roster: [red!.id],
      score: 1,
    });
    await db.insert(schema.playerMatchStats).values({
      playerId: red!.id,
      matchId: emptied!.id,
      matchCost: 1,
      averageScore: 600_000,
      averagePlacement: 1,
      averageMisses: 0,
      averageAccuracy: 0.95,
      gamesPlayed: 1,
      gamesWon: 1,
      gamesLost: 0,
      won: true,
      teammateIds: [],
      opponentIds: [],
    });

    const service = new TournamentStatsService({
      db,
      logger: noopLogger,
      calculator: new TournamentStatsCalculator(),
    });
    expect(await service.processTournamentStats(tournament.id)).toEqual({
      status: 'processed',
    });

    const matchIds = [rated!.id, emptied!.id];
    const matchRosterMatches = await db
      .select({ matchId: schema.matchRosters.matchId })
      .from(schema.matchRosters)
      .where(inArray(schema.matchRosters.matchId, matchIds));
    const matchStatMatches = await db
      .select({ matchId: schema.playerMatchStats.matchId })
      .from(schema.playerMatchStats)
      .where(inArray(schema.playerMatchStats.matchId, matchIds));
    const gameRosterGames = await db
      .select({ gameId: schema.gameRosters.gameId })
      .from(schema.gameRosters)
      .where(
        inArray(schema.gameRosters.gameId, [ratedGame!.id, emptiedGame!.id])
      );

    expect(matchRosterMatches.map((row) => row.matchId)).toEqual([
      rated!.id,
      rated!.id,
    ]);
    expect(matchStatMatches.map((row) => row.matchId)).toEqual([
      rated!.id,
      rated!.id,
    ]);
    expect(gameRosterGames.map((row) => row.gameId)).toEqual([
      ratedGame!.id,
      ratedGame!.id,
    ]);
  });
});
