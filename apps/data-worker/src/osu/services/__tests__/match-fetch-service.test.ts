import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { API } from 'osu-api-v2-js';

import { mergeGameScoresInto } from '@otr/core/db/match-merge';
import { dbSchema, withAdminEdit, withAuditUserId } from '@otr/core/db';
import { DataFetchStatus } from '@otr/core/db/data-fetch-status';
import * as schema from '@otr/core/db/schema';
import {
  AuditActionType,
  GameRejectionReason,
  Mods,
  Ruleset,
  ScoreGrade,
  ScoreRejectionReason,
  ScoringType,
  Team,
  TeamType,
  VerificationStatus,
} from '@otr/core/osu';

import type { DatabaseClient } from '../../../db';
import type { Logger } from '../../../logging/logger';
import type { RateLimiter } from '../../../rate-limiter';
import type { TournamentDataCompletionService } from '../tournament-data-completion-service';

// The client module reads worker env at import time.
mock.module('../../client', () => ({
  APIError: class APIError extends Error {},
}));

const { MatchFetchService } = await import('../match-fetch-service');
const { APIError } = await import('../../client');

// Set by the `checks` job in .github/workflows/ci.yml.
const url = process.env.SEARCH_TEST_DATABASE_URL;

const NAME_PREFIX = 'match-fetch-merged-';
const HOLDER_OSU_ID = 999_217_001;
const FETCHED_OSU_ID = 999_217_002;
const HELD_GAME_OSU_ID = 999_217_101;
const NEW_GAME_OSU_ID = 999_217_102;
const ROOM_BEATMAP_OSU_ID = 999_217_103;

const silentLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child() {
    return this;
  },
} as unknown as Logger;

const rateLimiter: RateLimiter = { schedule: (task) => task() };

/** osu!'s response for the fetched match: one game another match holds, one new. */
const fetchedMatchResponse = {
  match: { id: FETCHED_OSU_ID, name: `${NAME_PREFIX}from osu!` },
  first_event_id: 1,
  latest_event_id: 2,
  users: [],
  events: [HELD_GAME_OSU_ID, NEW_GAME_OSU_ID].map((gameId, index) => ({
    id: index + 1,
    detail: { type: 'other' },
    game: { id: gameId, beatmap_id: 1, mode_int: 0, scores: [] },
  })),
};

/** osu!'s response for the fetched lazer room, with the same two games. */
const fetchedRoomResponse = {
  first_event_id: 1,
  last_event_id: 3,
  room: {
    id: FETCHED_OSU_ID,
    name: `${NAME_PREFIX}room from osu!`,
    type: 'head_to_head',
  },
  events: [
    {
      id: 1,
      event_type: 'game_started',
      playlist_item_id: HELD_GAME_OSU_ID,
      created_at: '2026-10-01T18:05:00Z',
    },
    {
      id: 2,
      event_type: 'game_completed',
      playlist_item_id: HELD_GAME_OSU_ID,
      created_at: '2026-10-01T18:08:00Z',
    },
    { id: 3, event_type: 'room_disbanded' },
  ],
  playlist_items: [HELD_GAME_OSU_ID, NEW_GAME_OSU_ID].map((id) => ({
    id,
    beatmap_id: ROOM_BEATMAP_OSU_ID,
    ruleset_id: 0,
  })),
  users: [],
};

describe.skipIf(!url)(
  'MatchFetchService with games another match holds',
  () => {
    const pool = new Pool({ connectionString: url });
    const db = drizzle(pool, { schema: dbSchema }) as unknown as DatabaseClient;
    let tournamentId = 0;
    let holderId = 0;
    let fetchedId = 0;
    const completedTournaments: number[] = [];

    const service = new MatchFetchService({
      db,
      api: {
        getMatch: async () => fetchedMatchResponse,
        getRoomEvents: async () => fetchedRoomResponse,
      } as unknown as API,
      rateLimiter,
      logger: silentLogger,
      publishBeatmapFetches: async () => {},
      dataCompletion: {
        checkAndTriggerAutomationChecksIfComplete: async (id: number) => {
          completedTournaments.push(id);
        },
        updateMatchFetchStatus: async () => {},
      } as unknown as TournamentDataCompletionService,
    });

    const seedGame = (matchId: number, osuId: number) =>
      db.insert(schema.games).values({
        osuId,
        ruleset: Ruleset.Osu,
        scoringType: 3,
        teamType: 0,
        mods: 0,
        matchId,
      });

    const gamesOf = (matchId: number) =>
      db
        .select({ osuId: schema.games.osuId })
        .from(schema.games)
        .where(eq(schema.games.matchId, matchId));

    const removeSeed = async () => {
      // Cascades to matches, games and merges
      await db
        .delete(schema.tournaments)
        .where(like(schema.tournaments.name, `${NAME_PREFIX}%`));
      await db
        .delete(schema.beatmaps)
        .where(eq(schema.beatmaps.osuId, ROOM_BEATMAP_OSU_ID));
    };

    beforeEach(async () => {
      await removeSeed();
      completedTournaments.length = 0;

      const [tournament] = await db
        .insert(schema.tournaments)
        .values({
          name: `${NAME_PREFIX}tournament`,
          abbreviation: 'MFM',
          forumUrl: 'https://osu.ppy.sh/community/forums/topics/999217',
          rankRangeLowerBound: 1,
          ruleset: Ruleset.Osu,
          lobbySize: 4,
        })
        .returning({ id: schema.tournaments.id });
      tournamentId = tournament!.id;

      const matches = await db
        .insert(schema.matches)
        .values([
          { osuId: HOLDER_OSU_ID, name: `${NAME_PREFIX}holder`, tournamentId },
          { osuId: FETCHED_OSU_ID, tournamentId },
        ])
        .returning({ id: schema.matches.id, osuId: schema.matches.osuId });
      holderId = matches.find((m) => m.osuId === HOLDER_OSU_ID)!.id;
      fetchedId = matches.find((m) => m.osuId === FETCHED_OSU_ID)!.id;

      await seedGame(holderId, HELD_GAME_OSU_ID);
    });

    afterAll(async () => {
      await removeSeed();
      await pool.end();
    });

    it('records the fetched match as merged into the match holding its games, and stores none of them', async () => {
      expect(await service.fetchAndPersist(FETCHED_OSU_ID, false)).toBe(true);

      const merges = await db
        .select({
          matchId: schema.matchMerges.matchId,
          mergedMatchId: schema.matchMerges.mergedMatchId,
          osuId: schema.matchMerges.osuId,
          isLazer: schema.matchMerges.isLazer,
          name: schema.matchMerges.name,
        })
        .from(schema.matchMerges)
        .where(eq(schema.matchMerges.osuId, FETCHED_OSU_ID));
      expect(merges).toEqual([
        {
          matchId: holderId,
          mergedMatchId: fetchedId,
          osuId: FETCHED_OSU_ID,
          isLazer: false,
          name: `${NAME_PREFIX}from osu!`,
        },
      ]);

      const fetched = await db
        .select({ id: schema.matches.id })
        .from(schema.matches)
        .where(eq(schema.matches.id, fetchedId));
      expect(fetched).toEqual([]);

      expect(await gamesOf(holderId)).toEqual([{ osuId: HELD_GAME_OSU_ID }]);
      const newGame = await db
        .select({ id: schema.games.id })
        .from(schema.games)
        .where(inArray(schema.games.osuId, [NEW_GAME_OSU_ID]));
      expect(newGame).toEqual([]);

      expect(completedTournaments).toEqual([tournamentId]);
    });

    it('keeps the holding match’s copy of a game the fetched match also stored', async () => {
      await seedGame(fetchedId, HELD_GAME_OSU_ID);

      await service.fetchAndPersist(FETCHED_OSU_ID, false);

      expect(await gamesOf(holderId)).toEqual([{ osuId: HELD_GAME_OSU_ID }]);
      const copies = await db
        .select({ id: schema.games.id })
        .from(schema.games)
        .where(eq(schema.games.osuId, HELD_GAME_OSU_ID));
      expect(copies).toHaveLength(1);
    });

    it('keeps a lazer room separate from a stable match with the same numeric game id', async () => {
      const [room] = await db
        .insert(schema.matches)
        .values({ osuId: FETCHED_OSU_ID, isLazer: true, tournamentId })
        .returning();
      await service.fetchAndPersist(FETCHED_OSU_ID, true);
      expect(
        (
          await db.query.matches.findFirst({
            where: eq(schema.matches.id, room!.id),
          })
        )?.id
      ).toBe(room!.id);
      expect(await gamesOf(room!.id)).toEqual([{ osuId: HELD_GAME_OSU_ID }]);
      expect(await gamesOf(holderId)).toEqual([{ osuId: HELD_GAME_OSU_ID }]);
    });

    it('records a fetched lazer room as merged into the match holding its games', async () => {
      await db
        .update(schema.matches)
        .set({ isLazer: true })
        .where(eq(schema.matches.id, holderId));
      const [room] = await db
        .insert(schema.matches)
        .values({ osuId: FETCHED_OSU_ID, isLazer: true, tournamentId })
        .returning({ id: schema.matches.id });

      expect(await service.fetchAndPersist(FETCHED_OSU_ID, true)).toBe(true);

      const merges = await db
        .select({
          matchId: schema.matchMerges.matchId,
          mergedMatchId: schema.matchMerges.mergedMatchId,
          isLazer: schema.matchMerges.isLazer,
          name: schema.matchMerges.name,
        })
        .from(schema.matchMerges)
        .where(eq(schema.matchMerges.osuId, FETCHED_OSU_ID));
      expect(merges).toEqual([
        {
          matchId: holderId,
          mergedMatchId: room!.id,
          isLazer: true,
          name: `${NAME_PREFIX}room from osu!`,
        },
      ]);
      expect(await gamesOf(holderId)).toEqual([{ osuId: HELD_GAME_OSU_ID }]);
    });
  }
);

const STABLE_PREFIX = 'match-fetch-stable-';
const STABLE_MATCH_OSU_ID = 999_218_001;
const RED_PLAYER = {
  id: 999_218_101,
  username: 'stable-red',
  country_code: 'US',
};
const BLUE_PLAYER = {
  id: 999_218_102,
  username: 'stable-blue',
  country_code: 'KR',
};
const FIRST_BEATMAP_OSU_ID = 999_218_301;
const SECOND_BEATMAP_OSU_ID = 999_218_302;
const STABLE_GAME_OSU_IDS = [999_218_201, 999_218_202, 999_218_203];

/** A stable score as osu!'s match endpoint returns it. */
const stableScore = (
  player: { id: number },
  team: 'red' | 'blue',
  totalScore: number,
  mods: string[]
) => ({
  user_id: player.id,
  total_score: totalScore,
  legacy_total_score: totalScore,
  accuracy: 0.97,
  max_combo: 412,
  mods,
  rank: 'A',
  passed: true,
  is_perfect_combo: false,
  legacy_perfect: false,
  statistics: { great: 380, ok: 12, meh: 3, miss: 2 },
  match: { slot: team === 'red' ? 0 : 1, team, pass: true },
});

const stableGameEvent = (
  eventId: number,
  gameId: number,
  beatmapId: number,
  redTotal: number
) => ({
  id: eventId,
  detail: { type: 'other' },
  timestamp: '2026-10-01T18:05:00+00:00',
  game: {
    id: gameId,
    beatmap_id: beatmapId,
    mode_int: 0,
    scoring_type: 'scorev2',
    team_type: 'team-vs',
    mods: ['NF'],
    start_time: '2026-10-01T18:05:00+00:00',
    end_time: '2026-10-01T18:09:00+00:00',
    scores: [
      stableScore(RED_PLAYER, 'red', redTotal, ['NF', 'HD']),
      stableScore(BLUE_PLAYER, 'blue', 400_000, ['NF', 'EZ']),
    ],
  },
});

/**
 * Stands in for osu!'s match endpoint. The match has events 1 to 5, and the
 * first page holds only 2 and 3, so its other games are reached only by
 * paging `before` and `after` that page, as osu! pages a long match.
 */
const stableMatchApi = (options: { redTotal?: number; error?: Error }) => {
  const redTotal = options.redTotal ?? 500_000;
  const events = [
    { id: 1, detail: { type: 'match-created' }, timestamp: '' },
    stableGameEvent(2, STABLE_GAME_OSU_IDS[0]!, FIRST_BEATMAP_OSU_ID, redTotal),
    stableGameEvent(
      3,
      STABLE_GAME_OSU_IDS[1]!,
      SECOND_BEATMAP_OSU_ID,
      redTotal
    ),
    stableGameEvent(4, STABLE_GAME_OSU_IDS[2]!, FIRST_BEATMAP_OSU_ID, redTotal),
    { id: 5, detail: { type: 'match-disbanded' }, timestamp: '' },
  ];

  return {
    getMatch: async (
      _osuId: number,
      query?: { before?: number; after?: number }
    ) => {
      if (options.error) throw options.error;
      const page =
        query?.before !== undefined
          ? events.filter((event) => event.id < query.before!)
          : query?.after !== undefined
            ? events.filter((event) => event.id > query.after!)
            : events.filter((event) => event.id === 2 || event.id === 3);
      return {
        match: {
          id: STABLE_MATCH_OSU_ID,
          name: `${STABLE_PREFIX}OWC: (Red) vs (Blue)`,
          start_time: '2026-10-01T18:00:00+00:00',
          end_time: '2026-10-01T18:40:00+00:00',
        },
        first_event_id: 1,
        latest_event_id: 5,
        users: [RED_PLAYER, BLUE_PLAYER],
        events: page,
      };
    },
  } as unknown as API;
};

/**
 * An osu! API error with the HTTP status osu! answered, made from the mocked
 * client's `APIError`, a plain `Error` subclass.
 */
const osuError = (status: number) =>
  Object.assign(
    new (APIError as unknown as new (message: string) => Error)(
      `osu! answered ${status}`
    ),
    { response: { status_code: status } }
  );

describe.skipIf(!url)('MatchFetchService fetching a stable match', () => {
  const pool = new Pool({ connectionString: url });
  const db = drizzle(pool, { schema: dbSchema }) as unknown as DatabaseClient;
  const playerOsuIds = [RED_PLAYER.id, BLUE_PLAYER.id];
  const beatmapOsuIds = [FIRST_BEATMAP_OSU_ID, SECOND_BEATMAP_OSU_ID];
  let matchId = 0;
  let queuedBeatmaps: number[][] = [];
  let statusUpdates: Array<[number, number]> = [];

  const serviceFor = (api: API) =>
    new MatchFetchService({
      db,
      api,
      rateLimiter,
      logger: silentLogger,
      publishBeatmapFetches: async (_tx, osuBeatmapIds) => {
        queuedBeatmaps.push(osuBeatmapIds);
      },
      dataCompletion: {
        checkAndTriggerAutomationChecksIfComplete: async () => {},
        updateMatchFetchStatus: async (id: number, status: number) => {
          statusUpdates.push([id, status]);
        },
      } as unknown as TournamentDataCompletionService,
    });

  const storedGames = () =>
    db
      .select({
        osuId: schema.games.osuId,
        beatmapOsuId: schema.beatmaps.osuId,
        ruleset: schema.games.ruleset,
        scoringType: schema.games.scoringType,
        teamType: schema.games.teamType,
        mods: schema.games.mods,
        verificationStatus: schema.games.verificationStatus,
        rejectionReason: schema.games.rejectionReason,
      })
      .from(schema.games)
      .innerJoin(
        schema.beatmaps,
        eq(schema.beatmaps.id, schema.games.beatmapId)
      )
      .where(eq(schema.games.matchId, matchId))
      .orderBy(schema.games.osuId);

  const storedScores = () =>
    db
      .select({
        gameOsuId: schema.games.osuId,
        playerOsuId: schema.players.osuId,
        rawScore: schema.gameScores.rawScore,
        score: schema.gameScores.score,
        team: schema.gameScores.team,
        mods: schema.gameScores.mods,
        accuracy: schema.gameScores.accuracy,
        grade: schema.gameScores.grade,
        statGreat: schema.gameScores.statGreat,
        statMiss: schema.gameScores.statMiss,
        pass: schema.gameScores.pass,
        verificationStatus: schema.gameScores.verificationStatus,
        rejectionReason: schema.gameScores.rejectionReason,
      })
      .from(schema.gameScores)
      .innerJoin(schema.games, eq(schema.games.id, schema.gameScores.gameId))
      .innerJoin(
        schema.players,
        eq(schema.players.id, schema.gameScores.playerId)
      )
      .where(eq(schema.games.matchId, matchId))
      .orderBy(schema.games.osuId, schema.players.osuId);

  const removeSeed = async () => {
    // Cascades to matches, games and scores
    await db
      .delete(schema.tournaments)
      .where(like(schema.tournaments.name, `${STABLE_PREFIX}%`));
    await db
      .delete(schema.players)
      .where(inArray(schema.players.osuId, playerOsuIds));
    await db
      .delete(schema.beatmaps)
      .where(inArray(schema.beatmaps.osuId, beatmapOsuIds));
  };

  beforeEach(async () => {
    await removeSeed();
    queuedBeatmaps = [];
    statusUpdates = [];

    const [tournament] = await db
      .insert(schema.tournaments)
      .values({
        name: `${STABLE_PREFIX}tournament`,
        abbreviation: 'MFS',
        forumUrl: 'https://osu.ppy.sh/community/forums/topics/999218',
        rankRangeLowerBound: 1,
        ruleset: Ruleset.Osu,
        lobbySize: 1,
      })
      .returning({ id: schema.tournaments.id });
    const [match] = await db
      .insert(schema.matches)
      .values({ osuId: STABLE_MATCH_OSU_ID, tournamentId: tournament!.id })
      .returning({ id: schema.matches.id });
    matchId = match!.id;
  });

  afterAll(async () => {
    await removeSeed();
    await pool.end();
  });

  it('stores the match, every game on every page, their scores and players, and queues their beatmaps', async () => {
    expect(
      await serviceFor(stableMatchApi({})).fetchAndPersist(
        STABLE_MATCH_OSU_ID,
        false
      )
    ).toBe(true);

    const [match] = await db
      .select({
        name: schema.matches.name,
        startTime: schema.matches.startTime,
        endTime: schema.matches.endTime,
      })
      .from(schema.matches)
      .where(eq(schema.matches.id, matchId));
    expect(match!.name).toBe(`${STABLE_PREFIX}OWC: (Red) vs (Blue)`);
    expect(new Date(match!.startTime!).toISOString()).toBe(
      '2026-10-01T18:00:00.000Z'
    );
    expect(new Date(match!.endTime!).toISOString()).toBe(
      '2026-10-01T18:40:00.000Z'
    );
    expect(statusUpdates).toEqual([[matchId, DataFetchStatus.Fetched]]);

    const game = {
      ruleset: Ruleset.Osu,
      scoringType: ScoringType.ScoreV2,
      teamType: TeamType.TeamVs,
      mods: Mods.NoFail,
      verificationStatus: VerificationStatus.None,
      rejectionReason: GameRejectionReason.None,
    };
    expect(await storedGames()).toEqual([
      {
        osuId: STABLE_GAME_OSU_IDS[0]!,
        beatmapOsuId: FIRST_BEATMAP_OSU_ID,
        ...game,
      },
      {
        osuId: STABLE_GAME_OSU_IDS[1]!,
        beatmapOsuId: SECOND_BEATMAP_OSU_ID,
        ...game,
      },
      {
        osuId: STABLE_GAME_OSU_IDS[2]!,
        beatmapOsuId: FIRST_BEATMAP_OSU_ID,
        ...game,
      },
    ]);

    const scores = await storedScores();
    expect(scores).toHaveLength(6);
    const score = {
      accuracy: 0.97,
      grade: ScoreGrade.A,
      statGreat: 380,
      statMiss: 2,
      pass: true,
      verificationStatus: VerificationStatus.None,
      rejectionReason: ScoreRejectionReason.None,
    };
    expect(scores.slice(0, 2)).toEqual([
      {
        gameOsuId: STABLE_GAME_OSU_IDS[0]!,
        playerOsuId: RED_PLAYER.id,
        rawScore: 500_000,
        score: 500_000,
        team: Team.Red,
        mods: Mods.NoFail | Mods.Hidden,
        ...score,
      },
      {
        gameOsuId: STABLE_GAME_OSU_IDS[0]!,
        playerOsuId: BLUE_PLAYER.id,
        rawScore: 400_000,
        // Easy scores count 1.75 times over: 400,000 × 1.75
        score: 700_000,
        team: Team.Blue,
        mods: Mods.NoFail | Mods.Easy,
        ...score,
      },
    ]);

    const players = await db
      .select({
        osuId: schema.players.osuId,
        username: schema.players.username,
        country: schema.players.country,
      })
      .from(schema.players)
      .where(inArray(schema.players.osuId, playerOsuIds))
      .orderBy(schema.players.osuId);
    expect(players).toEqual([
      { osuId: RED_PLAYER.id, username: 'stable-red', country: 'US' },
      { osuId: BLUE_PLAYER.id, username: 'stable-blue', country: 'KR' },
    ]);

    // Each new beatmap once, queued with the games and marked as fetching
    expect(queuedBeatmaps).toEqual([beatmapOsuIds]);
    const beatmaps = await db
      .select({ dataFetchStatus: schema.beatmaps.dataFetchStatus })
      .from(schema.beatmaps)
      .where(inArray(schema.beatmaps.osuId, beatmapOsuIds));
    expect(beatmaps).toEqual([
      { dataFetchStatus: DataFetchStatus.Fetching },
      { dataFetchStatus: DataFetchStatus.Fetching },
    ]);
  });

  const refetch = async () => {
    await serviceFor(stableMatchApi({ redTotal: 650_000 })).fetchAndPersist(
      STABLE_MATCH_OSU_ID,
      false
    );
  };

  const headToHeadMatch = async ({ legacy = false } = {}) => {
    const {
      TournamentAutomationCheckService,
      GameAutomationChecks,
      MatchAutomationChecks,
      ScoreAutomationChecks,
      TournamentAutomationChecks,
    } = await import('../../../automation-checks');
    const events = STABLE_GAME_OSU_IDS.map((gameId, index) => {
      const event = stableGameEvent(
        index + 1,
        gameId,
        FIRST_BEATMAP_OSU_ID,
        500_000
      );
      return {
        ...event,
        game: {
          ...event.game,
          team_type: 'head-to-head',
          scores: event.game.scores.map((s) => ({
            ...s,
            match: { ...s.match, team: 'none' },
          })),
        },
      };
    });
    const api = {
      getMatch: async () => ({
        ...(await stableMatchApi({}).getMatch(STABLE_MATCH_OSU_ID)),
        first_event_id: 1,
        latest_event_id: events.length,
        events,
      }),
    } as unknown as API;
    const fetch = () =>
      serviceFor(api).fetchAndPersist(STABLE_MATCH_OSU_ID, false);
    await fetch();
    const match = await db.query.matches.findFirst({
      where: eq(schema.matches.id, matchId),
    });
    const checks = new TournamentAutomationCheckService({
      db,
      logger: silentLogger,
      gameChecks: new GameAutomationChecks(),
      matchChecks: new MatchAutomationChecks(),
      scoreChecks: new ScoreAutomationChecks(),
      tournamentChecks: new TournamentAutomationChecks(),
    });
    if (legacy) {
      // Recreate a former release's conversion, including its original
      // audit links. No current automation should create one.
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`select set_config('otr.converting_duels','on',true)`
        );
        await tx
          .update(schema.games)
          .set({ teamType: TeamType.TeamVs })
          .where(eq(schema.games.matchId, matchId));
        await tx.execute(sql`UPDATE game_scores s SET team=CASE WHEN p.osu_id=${RED_PLAYER.id} THEN ${Team.Red}::integer ELSE ${Team.Blue}::integer END
          FROM players p,games g WHERE p.id=s.player_id AND g.id=s.game_id AND g.match_id=${matchId}`);
      });
    }
    await checks.processAutomationChecks(match!.tournamentId);
    const teams = async () => (await storedScores()).map((s) => s.team);
    const assigned = await teams();
    expect(assigned).toHaveLength(6);
    if (legacy) {
      expect(assigned.filter((t) => t === Team.Red)).toHaveLength(3);
      expect(assigned.filter((t) => t === Team.Blue)).toHaveLength(3);
    } else {
      expect(assigned).toEqual(Array(6).fill(Team.NoTeam));
      expect((await storedGames()).map((g) => g.teamType)).toEqual(
        Array(3).fill(TeamType.HeadToHead)
      );
    }
    await db
      .update(schema.tournaments)
      .set({ verificationStatus: VerificationStatus.Verified })
      .where(eq(schema.tournaments.id, match!.tournamentId));
    await db
      .update(schema.matches)
      .set({ verificationStatus: VerificationStatus.Verified })
      .where(eq(schema.matches.id, matchId));
    return {
      fetch,
      teams,
      assigned,
      runChecks: () => checks.processAutomationChecks(match!.tournamentId),
    };
  };

  it('keeps new 1v1 games neutral through checks, verification and repeated refetches', async () => {
    const { fetch, teams, assigned, runChecks } = await headToHeadMatch();
    await fetch();
    await fetch();
    await runChecks();
    expect((await storedGames()).map((g) => g.teamType)).toEqual(
      Array(3).fill(TeamType.HeadToHead)
    );
    expect(await teams()).toEqual(assigned);
  });

  it('keeps pre-existing conversions intact until the historical migration', async () => {
    const { fetch, teams, assigned, runChecks } = await headToHeadMatch({
      legacy: true,
    });
    await fetch();
    await fetch();
    await runChecks();
    expect((await storedGames()).map((g) => g.teamType)).toEqual(
      Array(3).fill(TeamType.TeamVs)
    );
    expect(await teams()).toEqual(assigned);
  });

  it('restores the original converted team when an excluded score returns', async () => {
    const { fetch, teams, assigned, runChecks } = await headToHeadMatch({
      legacy: true,
    });
    const [game] = await db
      .select()
      .from(schema.games)
      .where(eq(schema.games.matchId, matchId))
      .orderBy(schema.games.osuId);
    const [score] = await db
      .select()
      .from(schema.gameScores)
      .where(eq(schema.gameScores.gameId, game!.id))
      .orderBy(schema.gameScores.id);
    await db.transaction((tx) =>
      withAuditUserId(tx, 42, () =>
        tx.delete(schema.gameScores).where(eq(schema.gameScores.id, score!.id))
      )
    );
    await fetch();
    expect(await teams()).toHaveLength(5);
    // The editor releases the exclusion and links the deletion on the match audit.
    await db.transaction(async (tx) => {
      const released = await tx
        .delete(schema.removedScores)
        .where(eq(schema.removedScores.matchId, matchId))
        .returning({
          osuGameId: schema.removedScores.osuGameId,
          playerId: schema.removedScores.playerId,
          auditId: schema.removedScores.auditId,
        });
      expect(released).toHaveLength(1);
      await tx.insert(schema.matchAudits).values({
        referenceId: matchId,
        referenceIdLock: matchId,
        actionUserId: 42,
        actionType: AuditActionType.Updated,
        changes: {
          excluded_plays: { originalValue: released, newValue: null },
        },
      });
    });
    await fetch();
    await runChecks();
    expect(await teams()).toEqual(assigned);
    await fetch();
    expect(await teams()).toEqual(assigned);
    const restored = await db.query.gameScores.findFirst({
      where: and(
        eq(schema.gameScores.gameId, game!.id),
        eq(schema.gameScores.playerId, score!.playerId)
      ),
    });
    expect(restored!.id).not.toBe(score!.id);
    const source = await db.query.gameScoreSources.findFirst({
      where: eq(schema.gameScoreSources.objectId, restored!.id),
    });
    expect(source?.field).toBe('team');
    const audit = await db.query.gameScoreAudits.findFirst({
      where: eq(schema.gameScoreAudits.id, source!.auditId),
    });
    expect(audit?.changes).toMatchObject({
      team: {
        newValue: score!.team,
        modification: 'conversion',
        newSource: { value: Team.NoTeam },
      },
    });
  });

  it('refreshes unedited fields but keeps corrections linked to the exact audit row', async () => {
    await serviceFor(stableMatchApi({})).fetchAndPersist(
      STABLE_MATCH_OSU_ID,
      false
    );
    const [game] = await db
      .select()
      .from(schema.games)
      .where(eq(schema.games.osuId, STABLE_GAME_OSU_IDS[0]!));
    const [score] = await db
      .select()
      .from(schema.gameScores)
      .where(eq(schema.gameScores.gameId, game!.id))
      .orderBy(schema.gameScores.id);
    await db.transaction(async (tx) => {
      await withAdminEdit(tx, 42, 'matches', matchId, () =>
        tx
          .update(schema.matches)
          .set({ name: STABLE_PREFIX + 'fixed' })
          .where(eq(schema.matches.id, matchId))
      );
      await withAdminEdit(tx, 42, 'games', game!.id, () =>
        tx
          .update(schema.games)
          .set({ mods: Mods.None })
          .where(eq(schema.games.id, game!.id))
      );
      await withAdminEdit(tx, 42, 'game_scores', score!.id, () =>
        tx
          .update(schema.gameScores)
          .set({
            accuracy: 0.81,
            statMiss: null,
            mods: Mods.Easy,
            placement: 2,
            verificationStatus: VerificationStatus.Rejected,
            rejectionReason: ScoreRejectionReason.InvalidMods,
          })
          .where(eq(schema.gameScores.id, score!.id))
      );
    });
    await refetch();
    await refetch();
    const [match] = await db
      .select()
      .from(schema.matches)
      .where(eq(schema.matches.id, matchId));
    expect(match!.name).toBe(STABLE_PREFIX + 'fixed');
    expect((await storedGames())[0]!.mods).toBe(Mods.None);
    const [updated] = await db
      .select()
      .from(schema.gameScores)
      .where(eq(schema.gameScores.id, score!.id));
    expect(updated).toMatchObject({
      accuracy: 0.81,
      statMiss: null,
      mods: Mods.Easy,
      placement: 2,
      rawScore: 650_000,
      score: 1_137_500,
      verificationStatus: VerificationStatus.Rejected,
      rejectionReason: ScoreRejectionReason.InvalidMods,
    });
    const links = await pool.query(
      `SELECT c.field, a.action_user_id, a.reference_id_lock, a.changes ? c.field AS linked
      FROM game_score_modifications c JOIN game_score_audits a ON a.id=c.audit_id
      WHERE c.object_id=$1 ORDER BY c.field`,
      [score!.id]
    );
    expect(links.rows).toEqual(
      ['accuracy', 'mods', 'placement', 'rejection_reason', 'stat_miss'].map(
        (field) => ({
          field,
          action_user_id: 42,
          reference_id_lock: score!.id,
          linked: true,
        })
      )
    );
  });

  it('does not resurrect a deleted score or a game merged into another play', async () => {
    await serviceFor(stableMatchApi({})).fetchAndPersist(
      STABLE_MATCH_OSU_ID,
      false
    );
    const games = await db
      .select()
      .from(schema.games)
      .where(eq(schema.games.matchId, matchId))
      .orderBy(schema.games.osuId);
    const scores = await db
      .select()
      .from(schema.gameScores)
      .where(eq(schema.gameScores.gameId, games[0]!.id))
      .orderBy(schema.gameScores.id);
    const childScores = await db
      .select()
      .from(schema.gameScores)
      .where(eq(schema.gameScores.gameId, games[2]!.id))
      .orderBy(schema.gameScores.id);
    await db.transaction((tx) =>
      withAuditUserId(tx, 42, async () => {
        await tx
          .delete(schema.gameScores)
          .where(
            inArray(schema.gameScores.id, [scores[0]!.id, childScores[1]!.id])
          );

        await mergeGameScoresInto(tx, games[0]!.id, [games[2]!.id]);
        await tx
          .delete(schema.gameScores)
          .where(eq(schema.gameScores.gameId, games[1]!.id));
      })
    );
    await refetch();
    expect(await storedGames()).toHaveLength(2);
    expect(
      (await storedScores()).find((s) => s.playerOsuId === RED_PLAYER.id)
        ?.rawScore
    ).toBe(650_000);
    expect(
      (
        await db
          .select({ id: schema.gameScores.id })
          .from(schema.gameScores)
          .where(
            inArray(
              schema.gameScores.gameId,
              games.map((g) => g.id)
            )
          )
          .orderBy(schema.gameScores.id)
      ).map((s) => s.id)
    ).toEqual([scores[1]!.id, childScores[0]!.id]);
  });

  it('does not overwrite a score moved before merge tracking with the discarded parent play', async () => {
    await serviceFor(stableMatchApi({})).fetchAndPersist(
      STABLE_MATCH_OSU_ID,
      false
    );
    const games = await db
      .select()
      .from(schema.games)
      .where(eq(schema.games.matchId, matchId))
      .orderBy(schema.games.osuId);
    const parent = games[0]!,
      child = games[2]!;
    const [red] = await db
      .select()
      .from(schema.gameScores)
      .where(eq(schema.gameScores.gameId, child.id))
      .orderBy(schema.gameScores.id);
    // A move in the original audit history with no post-migration ownership records.
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`DELETE FROM game_scores WHERE game_id=${parent.id} AND player_id=${red!.playerId}`
      );
      await tx
        .update(schema.gameScores)
        .set({ gameId: parent.id, rawScore: 818181 })
        .where(eq(schema.gameScores.id, red!.id));
      await tx.delete(schema.games).where(eq(schema.games.id, child.id));
      await tx.insert(schema.legacyRefetches).values({ matchId });
    });
    await refetch();
    await refetch();
    expect(
      (
        await db.query.gameScores.findFirst({
          where: eq(schema.gameScores.id, red!.id),
        })
      )?.rawScore
    ).toBe(818181);
  });

  it('keeps a late score attached to its original merged game across refetches', async () => {
    await refetch();
    const games = await db
      .select()
      .from(schema.games)
      .where(eq(schema.games.matchId, matchId))
      .orderBy(schema.games.osuId);
    const [player] = await db
      .select()
      .from(schema.players)
      .where(eq(schema.players.osuId, RED_PLAYER.id));
    const [red, blue] = await db
      .select()
      .from(schema.gameScores)
      .where(eq(schema.gameScores.gameId, games[2]!.id))
      .orderBy(schema.gameScores.id);
    // The first payload did not include the red score for the child.
    await db.delete(schema.gameScores).where(eq(schema.gameScores.id, red!.id));
    await db.transaction((tx) =>
      withAuditUserId(tx, 42, async () => {
        await tx
          .delete(schema.gameScores)
          .where(eq(schema.gameScores.id, blue!.id));
        await tx.execute(
          sql`delete from game_scores where game_id=${games[0]!.id} and player_id=${player!.id}`
        );
        await mergeGameScoresInto(tx, games[0]!.id, [games[2]!.id]);
      })
    );
    await refetch();
    await refetch();
    expect(
      (await storedScores()).filter((s) => s.gameOsuId === games[0]!.osuId)
    ).toHaveLength(2);
  });

  // The middle game starts and ends on different pages. osu! includes
  // its playlist item on both, and only the oldest page has the first player.
  const pagedRoom = async (failure?: 'stalled' | 'truncated' | 'missing') => {
    await db
      .update(schema.matches)
      .set({ isLazer: true })
      .where(eq(schema.matches.id, matchId));
    const items = STABLE_GAME_OSU_IDS.map((id, i) => ({
      id,
      beatmap_id: i === 0 ? FIRST_BEATMAP_OSU_ID : SECOND_BEATMAP_OSU_ID,
      ruleset_id: 0,
      details: { room_type: 'head_to_head', teams: null },
      scores: [
        stableScore(i === 0 ? RED_PLAYER : BLUE_PLAYER, 'red', 500000, []),
      ],
    }));
    const events = [
      ...items.flatMap((item, i) =>
        ['game_started', 'game_completed'].map((event_type, j) => ({
          id: 10 + 20 * i + 10 * j,
          event_type,
          playlist_item_id: item.id,
          created_at: `2026-10-01T18:0${2 * i + j}:00Z`,
        }))
      ),
      { id: 70, event_type: 'room_disbanded', playlist_item_id: null },
    ];
    events.splice(
      3,
      0,
      { id: 31, event_type: 'player_joined', playlist_item_id: null },
      { id: 32, event_type: 'player_left', playlist_item_id: null }
    );
    const api = new API({
      request: async (method, endpoint, params) => {
        expect(method).toBe('get');
        expect(endpoint).toEqual(['rooms', STABLE_MATCH_OSU_ID, 'events']);
        const before = params?.before;
        if (before && failure === 'missing') throw osuError(404);
        const page = events
          .filter(
            (event) => !before || failure === 'stalled' || event.id < before
          )
          .slice(-3);
        return {
          room: {
            id: STABLE_MATCH_OSU_ID,
            name: STABLE_PREFIX + 'room',
            type: 'head_to_head',
          },
          first_event_id: 10,
          last_event_id: failure === 'truncated' ? 80 : 70,
          events: page,
          playlist_items: items.filter((item) =>
            page.some((e) => e.playlist_item_id === item.id)
          ),
          users: page.some((e) => e.id === 10)
            ? [RED_PLAYER, BLUE_PLAYER]
            : [BLUE_PLAYER],
        };
      },
    });
    return serviceFor(api).fetchAndPersist(STABLE_MATCH_OSU_ID, true);
  };

  it('stores early lazer games, split games and their players across room event pages', async () => {
    expect(await pagedRoom()).toBe(true);
    expect((await storedGames()).map((g) => g.osuId)).toEqual(
      STABLE_GAME_OSU_IDS
    );
    expect(
      (await storedScores()).map((s) => [s.gameOsuId, s.playerOsuId])
    ).toEqual([
      [STABLE_GAME_OSU_IDS[0], RED_PLAYER.id],
      [STABLE_GAME_OSU_IDS[1], BLUE_PLAYER.id],
      [STABLE_GAME_OSU_IDS[2], BLUE_PLAYER.id],
    ]);
    expect(queuedBeatmaps.flat().sort()).toEqual(beatmapOsuIds);
    expect(statusUpdates).toEqual([[matchId, DataFetchStatus.Fetched]]);
  });

  it.each(['stalled', 'truncated'] as const)(
    'rejects %s lazer pagination without saving a partial match',
    async (failure) => {
      await expect(pagedRoom(failure)).rejects.toThrow(
        'Incomplete room event pagination'
      );
      expect(await storedGames()).toEqual([]);
      expect(queuedBeatmaps).toEqual([]);
      expect(statusUpdates).toEqual([]);
    }
  );

  it('handles a missing older room page without storing the newest games', async () => {
    expect(await pagedRoom('missing')).toBe(false);
    expect(await storedGames()).toEqual([]);
    expect(statusUpdates).toEqual([[matchId, DataFetchStatus.NotFound]]);
  });

  it('keeps each lazer game mode and its teams when the room switches modes', async () => {
    await db
      .update(schema.matches)
      .set({ isLazer: true })
      .where(eq(schema.matches.id, matchId));
    const items = STABLE_GAME_OSU_IDS.slice(0, 2).map((id, i) => ({
      id,
      beatmap_id: FIRST_BEATMAP_OSU_ID,
      ruleset_id: 0,
      required_mods: [],
      details:
        i === 0
          ? { room_type: 'head_to_head', teams: null }
          : {
              room_type: 'team_versus',
              teams: { [RED_PLAYER.id]: 'blue', [BLUE_PLAYER.id]: 'red' },
            },
      scores: [
        stableScore(RED_PLAYER, 'red', 500000, []),
        stableScore(BLUE_PLAYER, 'blue', 400000, []),
      ],
    }));
    for (const type of ['team_versus', 'head_to_head']) {
      const api = {
        getRoomEvents: async () => ({
          room: {
            name: STABLE_PREFIX + 'room',
            type,
            starts_at: '2026-10-01T18:00:00Z',
            ends_at: '2026-10-01T19:00:00Z',
          },
          first_event_id: 1,
          last_event_id: 5,
          users: [RED_PLAYER, BLUE_PLAYER],
          events: [
            ...items.flatMap((item, i) =>
              ['game_started', 'game_completed'].map((event_type, j) => ({
                id: 2 * i + j + 1,
                event_type,
                playlist_item_id: item.id,
                created_at: `2026-10-01T18:0${2 * i + j}:00Z`,
              }))
            ),
            { id: 5, event_type: 'room_disbanded' },
          ],
          playlist_items: items,
        }),
      } as unknown as API;
      expect(
        await serviceFor(api).fetchAndPersist(STABLE_MATCH_OSU_ID, true)
      ).toBe(true);
      expect((await storedGames()).map((g) => g.teamType)).toEqual([
        TeamType.HeadToHead,
        TeamType.TeamVs,
      ]);
      expect((await storedScores()).map((s) => s.team)).toEqual([
        Team.NoTeam,
        Team.NoTeam,
        Team.Blue,
        Team.Red,
      ]);
    }
  });

  const fetchRoom = async (speed: number, users = [RED_PLAYER]) => {
    const mods = [{ acronym: 'DT', settings: { speed_change: speed } }];
    const item = STABLE_GAME_OSU_IDS[0]!;
    const api = {
      getRoomEvents: async () => ({
        room: {
          name: STABLE_PREFIX + 'room',
          type: 'head_to_head',
          starts_at: '2026-10-01T18:00:00Z',
          ends_at: '2026-10-01T19:00:00Z',
        },
        first_event_id: 1,
        last_event_id: 3,
        users,
        events: ['game_started', 'game_completed', 'room_disbanded'].map(
          (event_type, i) => ({
            id: i + 1,
            event_type,
            playlist_item_id: item,
            created_at: `2026-10-01T18:0${i}:00Z`,
          })
        ),
        playlist_items: [
          {
            id: item,
            beatmap_id: FIRST_BEATMAP_OSU_ID,
            ruleset_id: 0,
            required_mods: mods,
            details: { teams: null },
            scores: [{ ...stableScore(RED_PLAYER, 'red', 500_000, []), mods }],
          },
        ],
      }),
    } as unknown as API;
    expect(
      await serviceFor(api).fetchAndPersist(STABLE_MATCH_OSU_ID, true)
    ).toBe(true);
  };

  it('does not complete a legacy lazer comparison with missing score users', async () => {
    await db
      .update(schema.matches)
      .set({ isLazer: true })
      .where(eq(schema.matches.id, matchId));
    await fetchRoom(1.2);
    const [game] = await db
      .select()
      .from(schema.games)
      .where(eq(schema.games.matchId, matchId));
    await db
      .delete(schema.gameScores)
      .where(eq(schema.gameScores.gameId, game!.id));
    await db.insert(schema.legacyRefetches).values({ matchId });
    await expect(fetchRoom(1.2, [])).rejects.toThrow('Incomplete room');
    await fetchRoom(1.2);
    expect(await storedScores()).toEqual([]);
  });

  it('retains edited lazer mods and updates the stored source when settings change', async () => {
    await db
      .update(schema.matches)
      .set({ isLazer: true })
      .where(eq(schema.matches.id, matchId));
    await fetchRoom(1.2);
    const [game] = await db
      .select()
      .from(schema.games)
      .where(eq(schema.games.matchId, matchId));
    const [original] = await db
      .select()
      .from(schema.gameScores)
      .where(eq(schema.gameScores.gameId, game!.id));
    await db.transaction((tx) =>
      withAdminEdit(tx, 42, 'game_scores', original!.id, async () => {
        await tx
          .update(schema.gameScores)
          .set({ mods: 0, lazerMods: null })
          .where(eq(schema.gameScores.gameId, game!.id));
      })
    );
    await fetchRoom(1.4);
    const [score] = await db
      .select()
      .from(schema.gameScores)
      .where(eq(schema.gameScores.gameId, game!.id));
    expect(score).toMatchObject({ mods: 0, lazerMods: null });
    expect(
      (
        await pool.query(
          "SELECT a.changes->'mods'->'newSource' as source FROM game_score_sources s JOIN game_score_audits a ON a.id=s.audit_id WHERE s.object_id=$1 and s.field='mods'",
          [score!.id]
        )
      ).rows[0].source.settings
    ).toEqual([{ acronym: 'DT', settings: { speed_change: 1.4 } }]);
  });

  it('preserves unexplained historical differences and records missing children for comparison', async () => {
    await refetch();
    const [first, second] = await db
      .select()
      .from(schema.games)
      .where(eq(schema.games.matchId, matchId))
      .orderBy(schema.games.id);
    await db
      .update(schema.games)
      .set({ mods: 0 })
      .where(eq(schema.games.id, first!.id));
    await db.delete(schema.games).where(eq(schema.games.id, second!.id));
    await db
      .delete(schema.gameScores)
      .where(eq(schema.gameScores.gameId, first!.id));
    await pool.query('INSERT INTO legacy_refetches(match_id) VALUES ($1)', [
      matchId,
    ]);
    await refetch();
    await refetch();
    expect(await storedGames()).toHaveLength(2);
    expect((await storedGames())[0]?.mods).toBe(0);
    expect(await storedScores()).toHaveLength(2);
    const [staged] = (
      await pool.query(
        'SELECT pending FROM legacy_refetches WHERE match_id=$1',
        [matchId]
      )
    ).rows;
    expect(staged.pending.games).toEqual([STABLE_GAME_OSU_IDS[1]]);
    expect(staged.pending.scores).toHaveLength(2);
    const audit = await pool.query(
      `SELECT changes->'mods'->>'modification' AS decision FROM game_audits WHERE reference_id=$1 ORDER BY id DESC LIMIT 1`,
      [first!.id]
    );
    expect(audit.rows).toEqual([{ decision: 'preserve' }]);
  });

  it('honors released plays on the first comparison without importing other missing scores', async () => {
    await refetch();
    const [first, second] = await db
      .select()
      .from(schema.games)
      .where(eq(schema.games.matchId, matchId))
      .orderBy(schema.games.osuId);
    const [red, blue] = await db
      .select()
      .from(schema.gameScores)
      .where(eq(schema.gameScores.gameId, first!.id))
      .orderBy(schema.gameScores.id);
    await db
      .delete(schema.gameScores)
      .where(eq(schema.gameScores.id, blue!.id));
    await db.insert(schema.legacyRefetches).values({ matchId });
    await db.transaction((tx) =>
      withAuditUserId(tx, 42, async () => {
        await tx
          .delete(schema.gameScores)
          .where(eq(schema.gameScores.id, red!.id));
        await tx.delete(schema.games).where(eq(schema.games.id, second!.id));
        const [score] = await tx
          .delete(schema.removedScores)
          .where(eq(schema.removedScores.matchId, matchId))
          .returning();
        const [game] = await tx
          .delete(schema.removedGames)
          .where(eq(schema.removedGames.matchId, matchId))
          .returning();
        await tx.insert(schema.matchAudits).values({
          referenceId: matchId,
          referenceIdLock: matchId,
          actionUserId: 42,
          actionType: AuditActionType.Updated,
          changes: {
            excluded_plays: {
              originalValue: [
                {
                  osuGameId: second!.osuId,
                  playerId: null,
                  auditId: game!.auditId,
                },
                {
                  osuGameId: first!.osuId,
                  playerId: red!.playerId,
                  auditId: score!.auditId,
                },
              ],
              newValue: null,
            },
          },
        });
      })
    );
    await refetch();
    await refetch();
    expect(await storedGames()).toHaveLength(3);
    const scores = await storedScores();
    expect(scores).toHaveLength(5);
    expect(
      scores
        .filter((s) => s.gameOsuId === first!.osuId)
        .map((s) => s.playerOsuId)
    ).toEqual([RED_PLAYER.id]);
    expect(scores.filter((s) => s.gameOsuId === second!.osuId)).toHaveLength(2);
  });

  it('does not accept a partial first comparison as a complete historical baseline', async () => {
    await refetch();
    await pool.query('INSERT INTO legacy_refetches(match_id) VALUES ($1)', [
      matchId,
    ]);
    const api = stableMatchApi({});
    const request = async (id: number, ...rest: unknown[]) => {
      const page = await api.getMatch(id);
      if (rest.length) return { ...page, events: [] };
      return page;
    };
    await expect(
      serviceFor({ ...api, getMatch: request } as API).fetchAndPersist(
        STABLE_MATCH_OSU_ID,
        false
      )
    ).rejects.toThrow('Incomplete match');
    expect(
      (
        await pool.query(
          'SELECT pending FROM legacy_refetches WHERE match_id=$1',
          [matchId]
        )
      ).rows
    ).toEqual([{ pending: null }]);
    expect((await storedScores())[0]?.rawScore).toBe(650_000);
  });

  it('uses decisions made while the remote request is in flight', async () => {
    await refetch();
    const api = stableMatchApi({});
    const get = api.getMatch.bind(api);
    let edited = false;
    const request = async (...args: Parameters<typeof get>) => {
      if (!edited) {
        edited = true;
        await db.transaction((tx) =>
          withAdminEdit(tx, 42, 'matches', matchId, () =>
            tx
              .update(schema.matches)
              .set({
                name: 'New title',
                verificationStatus: VerificationStatus.Rejected,
              })
              .where(eq(schema.matches.id, matchId))
          )
        );
      }
      return get(...args);
    };
    await serviceFor({ ...api, getMatch: request } as API).fetchAndPersist(
      STABLE_MATCH_OSU_ID,
      false
    );
    expect(
      (
        await db.query.matches.findFirst({
          where: eq(schema.matches.id, matchId),
        })
      )?.name
    ).toBe('New title');
    expect(
      (await storedScores()).filter(
        (s) => s.verificationStatus === VerificationStatus.Rejected
      )
    ).toHaveLength(6);
  });

  it('updates the stored games and scores when the match is fetched again', async () => {
    await serviceFor(stableMatchApi({})).fetchAndPersist(
      STABLE_MATCH_OSU_ID,
      false
    );

    await serviceFor(stableMatchApi({ redTotal: 650_000 })).fetchAndPersist(
      STABLE_MATCH_OSU_ID,
      false
    );

    expect(await storedGames()).toHaveLength(3);
    const scores = await storedScores();
    expect(scores).toHaveLength(6);
    expect(
      scores
        .filter((score) => score.playerOsuId === RED_PLAYER.id)
        .map((score) => score.rawScore)
    ).toEqual([650_000, 650_000, 650_000]);
  });

  it('stores the games and scores of a rejected match as rejected', async () => {
    await db
      .update(schema.matches)
      .set({ verificationStatus: VerificationStatus.Rejected })
      .where(eq(schema.matches.id, matchId));

    await serviceFor(stableMatchApi({})).fetchAndPersist(
      STABLE_MATCH_OSU_ID,
      false
    );

    const games = await storedGames();
    expect(games).toHaveLength(3);
    for (const game of games) {
      expect(game.verificationStatus).toBe(VerificationStatus.Rejected);
      expect(
        game.rejectionReason & GameRejectionReason.RejectedMatch
      ).toBeTruthy();
    }
    const scores = await storedScores();
    expect(scores).toHaveLength(6);
    for (const score of scores) {
      expect(score.verificationStatus).toBe(VerificationStatus.Rejected);
      expect(
        score.rejectionReason & ScoreRejectionReason.RejectedGame
      ).toBeTruthy();
    }
  });

  it.each([
    ['missing from osu!', 404, DataFetchStatus.NotFound],
    ['refused by osu!', 401, DataFetchStatus.Error],
  ])(
    'records a match %s and stores nothing',
    async (_case, httpStatus, fetchStatus) => {
      expect(
        await serviceFor(
          stableMatchApi({ error: osuError(httpStatus) })
        ).fetchAndPersist(STABLE_MATCH_OSU_ID, false)
      ).toBe(false);

      expect(statusUpdates).toEqual([[matchId, fetchStatus]]);
      expect(await storedGames()).toEqual([]);
      expect(queuedBeatmaps).toEqual([]);
    }
  );
});
