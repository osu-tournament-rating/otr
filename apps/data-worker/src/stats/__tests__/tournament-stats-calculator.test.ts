import { describe, expect, it } from 'bun:test';
import { Ruleset, Team, TeamType, VerificationStatus } from '@otr/core/osu';

import { TournamentStatsCalculator } from '../tournament-stats-calculator';
import type {
  StatsCalculationSuccess,
  StatsGame,
  StatsMatch,
  StatsScore,
  StatsTournament,
} from '../types';

type Mutable<T> = {
  -readonly [K in keyof T]: T[K];
};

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
        {
          id: 101,
          matchId: 10,
          teamType: TeamType.TeamVs,
          verificationStatus: VerificationStatus.Verified,
          rosters: [],
          scores: [
            {
              id: 5,
              gameId: 101,
              playerId: 1,
              score: 102_000,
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
              id: 6,
              gameId: 101,
              playerId: 2,
              score: 94_000,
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
              id: 7,
              gameId: 101,
              playerId: 3,
              score: 88_000,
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
              id: 8,
              gameId: 101,
              playerId: 4,
              score: 87_000,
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

/** A verified score worth `value`; the stats under test ignore the rest. */
const score = (
  gameId: number,
  playerId: number,
  team: Team,
  value: number,
  verificationStatus = VerificationStatus.Verified
): StatsScore => ({
  id: gameId * 100 + playerId,
  gameId,
  playerId,
  score: value,
  placement: 1,
  accuracy: 100,
  statMeh: 0,
  statOk: 0,
  statGreat: 300,
  statMiss: 0,
  statGood: null,
  statPerfect: null,
  team,
  ruleset: Ruleset.Osu,
  verificationStatus,
});

const game = (
  id: number,
  matchId: number,
  scores: StatsScore[],
  verificationStatus = VerificationStatus.Verified
): StatsGame => ({
  id,
  matchId,
  teamType: TeamType.TeamVs,
  verificationStatus,
  rosters: [],
  scores,
});

/** A verified match in which each of `playerIds` has a rating change. */
const match = (
  id: number,
  games: StatsGame[],
  playerIds: number[]
): StatsMatch => ({
  id,
  verificationStatus: VerificationStatus.Verified,
  games,
  playerRatingAdjustments: playerIds.map((playerId) => ({
    id: id * 100 + playerId,
    playerId,
    ratingBefore: 1000,
    ratingAfter: 1010,
  })),
});

const tournamentOf = (...matches: StatsMatch[]): StatsTournament => ({
  lobbySize: 2,
  id: 1,
  verificationStatus: VerificationStatus.Verified,
  matches,
});

const calculate = (tournament: StatsTournament) => {
  const result = new TournamentStatsCalculator().calculateAllStatistics(
    tournament
  );
  if (!result.success) {
    throw new Error(`Expected success, got: ${result.errorMessage}`);
  }
  return result;
};

const playerMatchStat = (
  result: StatsCalculationSuccess,
  matchId: number,
  playerId: number
) => {
  const stat = result.matches
    .find((entry) => entry.matchId === matchId)
    ?.playerMatchStats.find((entry) => entry.playerId === playerId);
  if (!stat) {
    throw new Error(`No stats for player ${playerId} in match ${matchId}`);
  }
  return stat;
};

const playerTournamentStat = (
  result: StatsCalculationSuccess,
  playerId: number
) => {
  const stat = result.playerTournamentStats.find(
    (entry) => entry.playerId === playerId
  );
  if (!stat) {
    throw new Error(`No tournament stats for player ${playerId}`);
  }
  return stat;
};

describe('TournamentStatsCalculator', () => {
  it('calculates statistics for verified tournaments', () => {
    const calculator = new TournamentStatsCalculator();
    const tournament = createVerifiedTournament();

    const result = calculator.calculateAllStatistics(tournament);
    expect(result.success).toBe(true);

    if (!result.success) {
      return;
    }

    expect(result.verifiedMatchesCount).toBe(1);
    expect(result.playerMatchStatsCount).toBe(4);
    expect(result.playerTournamentStatsCount).toBe(4);

    const [matchResult] = result.matches;
    expect(matchResult.matchRosters).toHaveLength(2);
    const redRoster = matchResult.matchRosters.find(
      (roster) => roster.team === Team.Red
    );
    expect(redRoster?.score).toBe(2);
    expect(redRoster?.roster).toEqual([1, 2]);

    const playerOneStats = matchResult.playerMatchStats.find(
      (stat) => stat.playerId === 1
    );
    expect(playerOneStats).toBeDefined();
    expect(playerOneStats?.won).toBe(true);
    expect(playerOneStats?.gamesPlayed).toBe(2);
    expect(playerOneStats?.gamesWon).toBe(2);
    expect(playerOneStats?.teammateIds).toEqual([2]);
    expect(playerOneStats?.opponentIds.sort()).toEqual([3, 4]);

    const playerTournamentStats = result.playerTournamentStats.find(
      (stat) => stat.playerId === 1
    );
    expect(playerTournamentStats).toBeDefined();
    expect(playerTournamentStats?.matchesPlayed).toBe(1);
    expect(playerTournamentStats?.matchesWon).toBe(1);
    expect(playerTournamentStats?.matchWinRate).toBeCloseTo(1);
    expect(playerTournamentStats?.averageRatingDelta).toBeCloseTo(10);
  });

  it('fails when tournament is not verified', () => {
    const calculator = new TournamentStatsCalculator();
    const tournament: Mutable<StatsTournament> = createVerifiedTournament();
    tournament.verificationStatus = VerificationStatus.PreVerified;

    const result = calculator.calculateAllStatistics(tournament);
    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }
    expect(result.errorMessage).toContain('is not verified');
  });

  it('skips a match without verified games and counts the rest', () => {
    const tournament = createVerifiedTournament();
    // Players 5 and 6 play only this match, whose one game is not verified.
    tournament.matches.push(
      match(
        11,
        [
          game(
            110,
            11,
            [score(110, 5, Team.Red, 500_000), score(110, 6, Team.Blue, 1)],
            VerificationStatus.PreVerified
          ),
        ],
        [5, 6]
      )
    );

    const result = calculate(tournament);

    expect(result.matches.map((entry) => entry.matchId)).toEqual([10]);
    expect(result.skippedMatchIds).toEqual([11]);
    expect(
      result.playerTournamentStats.map((stat) => stat.playerId).sort()
    ).toEqual([1, 2, 3, 4]);
  });

  it('skips a match without rating changes and counts the rest', () => {
    const tournament = createVerifiedTournament();
    // The rating run skips a match whose games all have one verified score.
    const unrated = match(
      11,
      [game(110, 11, [score(110, 5, Team.Red, 500_000)])],
      []
    );
    tournament.matches.push(unrated);

    const result = calculate(tournament);

    expect(result.matches.map((entry) => entry.matchId)).toEqual([10]);
    expect(result.skippedMatchIds).toEqual([11]);
    expect(playerTournamentStat(result, 1).matchesPlayed).toBe(1);
  });

  it('fails when no verified match can be counted', () => {
    const tournament = createVerifiedTournament();
    tournament.matches[0]!.playerRatingAdjustments = [];

    const result = new TournamentStatsCalculator().calculateAllStatistics(
      tournament
    );

    expect(result.success).toBe(false);
  });

  it('skips a verified game without verified scores and counts the match', () => {
    // An aborted lobby: verified with the rest of the match, but empty.
    const tournament = tournamentOf(
      match(
        10,
        [
          game(100, 10, [
            score(100, 1, Team.Red, 600_000),
            score(100, 2, Team.Blue, 400_000),
          ]),
          game(101, 10, []),
        ],
        [1, 2]
      )
    );

    const result = calculate(tournament);

    const [matchResult] = result.matches;
    expect(matchResult!.gameRosters.map((entry) => entry.gameId)).toEqual([
      100,
    ]);
    expect(playerMatchStat(result, 10, 1)).toMatchObject({
      gamesPlayed: 1,
      gamesWon: 1,
      won: true,
    });
  });

  it('skips an incomplete verified game before resolving the opponents, like the rating run', () => {
    const play = (id: number, players: number[]) => ({
      ...game(
        id,
        10,
        players.map((p) => score(id, p, Team.NoTeam, 10000 - p))
      ),
      teamType: TeamType.HeadToHead,
    });
    const games = [
      play(100, [1, 2]),
      play(101, [3]),
      play(102, [1, 2]),
      play(103, [2, 1]),
    ];
    const result = calculate({
      ...tournamentOf(match(10, games, [1, 2])),
      lobbySize: 1,
    });
    expect(result.matches[0]!.gameRosters.map((g) => g.gameId)).toEqual([
      100, 102, 103,
    ]);
    expect(result.matches[0]!.playerMatchStats).toHaveLength(2);
    expect(playerMatchStat(result, 10, 1)).toMatchObject({
      gamesPlayed: 3,
      gamesWon: 3,
      won: true,
      opponentIds: [2],
    });
  });

  it('counts a duel by player across color changes, neutral scores and draws', () => {
    const games = [
      {
        ...game(100, 10, [
          score(100, 1, Team.NoTeam, 6000),
          score(100, 2, Team.NoTeam, 5000),
          score(100, 3, Team.NoTeam, 0, VerificationStatus.Rejected),
        ]),
        teamType: TeamType.HeadToHead,
      },
      game(101, 10, [
        score(101, 2, Team.Red, 5000),
        score(101, 1, Team.Blue, 6000),
      ]),
      game(102, 10, [
        score(102, 1, Team.Red, 5000),
        score(102, 2, Team.Blue, 6000),
      ]),
      game(103, 10, [
        score(103, 2, Team.Blue, 6000),
        score(103, 1, Team.Red, 6000),
      ]),
    ];
    const row = { ...tournamentOf(match(10, games, [1, 2])), lobbySize: 1 };
    const before = structuredClone(row);
    const result = calculate(row);
    expect(row).toEqual(before);
    expect(playerMatchStat(result, 10, 1)).toMatchObject({
      won: true,
      gamesWon: 2,
      gamesLost: 1,
      teammateIds: [],
      opponentIds: [2],
    });
    expect(playerMatchStat(result, 10, 2)).toMatchObject({
      won: false,
      gamesWon: 1,
      gamesLost: 2,
      teammateIds: [],
      opponentIds: [1],
    });
    expect(playerTournamentStat(result, 2)).toMatchObject({
      matchesLost: 1,
      matchesWon: 0,
    });
    const stored = result.matches[0]!;
    expect(
      stored.matchRosters.map((r) => ({
        team: r.team,
        roster: r.roster,
        score: r.score,
      }))
    ).toEqual([
      { roster: [1], team: Team.NoTeam, score: 2 },
      { roster: [2], team: Team.NoTeam, score: 1 },
    ]);
    expect(stored.gameRosters[1]!.rosters).toEqual([
      { team: Team.Blue, roster: [1], score: 6000 },
      { team: Team.Red, roster: [2], score: 5000 },
    ]);
  });

  it('uses independent head-to-head evidence when both TeamVs scores are blue', () => {
    const games = [
      game(100, 10, [
        score(100, 1, Team.Blue, 5000),
        score(100, 2, Team.Blue, 6000),
      ]),
      {
        ...game(101, 10, [
          score(101, 1, Team.NoTeam, 5000),
          score(101, 2, Team.NoTeam, 6000),
        ]),
        teamType: TeamType.HeadToHead,
      },
    ];
    const result = calculate({
      ...tournamentOf(match(10, games, [1, 2])),
      lobbySize: 1,
    });
    expect(playerMatchStat(result, 10, 1)).toMatchObject({
      won: false,
      gamesWon: 0,
      gamesLost: 2,
    });
    expect(result.matches[0]!.gameRosters[0]!.rosters).toEqual([
      { team: Team.Blue, roster: [2], score: 6000 },
      { team: Team.Blue, roster: [1], score: 5000 },
    ]);
  });

  it('aligns a merged 1v1 with reversed colors without changing its source games', () => {
    const series = match(
      10,
      [
        game(100, 10, [
          score(100, 1, Team.Red, 8000),
          score(100, 2, Team.Blue, 6000),
        ]),
        game(101, 10, [
          score(101, 1, Team.Blue, 9000),
          score(101, 2, Team.Red, 7000),
        ]),
      ],
      [1, 2]
    );
    const result = calculate({ ...tournamentOf(series), lobbySize: 1 });
    expect(playerMatchStat(result, 10, 1)).toMatchObject({
      won: true,
      gamesWon: 2,
      opponentIds: [2],
    });
    expect(playerMatchStat(result, 10, 2)).toMatchObject({
      won: false,
      gamesLost: 2,
      opponentIds: [1],
    });
    expect(result.matches[0]!.gameRosters[1]!.rosters[0]).toMatchObject({
      roster: [1],
      team: Team.Blue,
    });
  });

  it('does not award a shared win when the only evidence is a single TeamVs color', () => {
    const t = tournamentOf(
      match(
        10,
        [
          game(100, 10, [
            score(100, 1, Team.Blue, 5000),
            score(100, 2, Team.Blue, 6000),
          ]),
        ],
        [1, 2]
      )
    );
    expect(
      new TournamentStatsCalculator().calculateAllStatistics({
        ...t,
        lobbySize: 1,
      }).success
    ).toBe(false);
  });

  it('resolves a connected rotation despite switched TeamVs colors', () => {
    const t = tournamentOf(
      match(
        10,
        [
          game(100, 10, [
            score(100, 1, Team.Red, 5000),
            score(100, 2, Team.Blue, 1000),
          ]),
          game(101, 10, [
            score(101, 3, Team.Blue, 4000),
            score(101, 4, Team.Red, 3000),
          ]),
          game(102, 10, [
            score(102, 1, Team.Red, 7000),
            score(102, 4, Team.Blue, 2000),
          ]),
          game(103, 10, [
            score(103, 2, Team.Red, 9000),
            score(103, 3, Team.Blue, 6000),
          ]),
        ],
        [1, 2, 3, 4]
      )
    );
    const result = calculate({ ...t, lobbySize: 1 });
    const expected = [
      { matchId: 10, team: Team.NoTeam, roster: [1, 3], score: 3 },
      { matchId: 10, team: Team.NoTeam, roster: [2, 4], score: 1 },
    ];
    expect(result.matches[0]?.matchRosters).toEqual(expected);
    expect(playerMatchStat(result, 10, 4)).toMatchObject({
      won: false,
      teammateIds: [2],
      opponentIds: [1, 3],
    });
  });
  it('uses the shared opponent without awarding both same-color players a win', () => {
    const t = tournamentOf(
      match(
        10,
        [
          game(100, 10, [
            score(100, 1, Team.Red, 4000),
            score(100, 2, Team.Blue, 6000),
          ]),
          game(101, 10, [
            score(101, 3, Team.Blue, 7000),
            score(101, 2, Team.Blue, 6000),
          ]),
        ],
        [1, 2, 3]
      )
    );
    const result = calculate({ ...t, lobbySize: 1 });
    expect(playerMatchStat(result, 10, 1)).toMatchObject({
      won: false,
      gamesWon: 0,
      gamesLost: 1,
      teammateIds: [3],
      opponentIds: [2],
    });
    expect(playerMatchStat(result, 10, 2)).toMatchObject({
      won: false,
      gamesWon: 1,
      gamesLost: 1,
      teammateIds: [],
      opponentIds: [1, 3],
    });
    expect(playerMatchStat(result, 10, 3)).toMatchObject({
      won: false,
      gamesWon: 1,
      gamesLost: 0,
      teammateIds: [1],
    });
  });
  it('keeps the tournament teammate who sat out the other match out of that match record', () => {
    const duel = (id: number, mid: number, p: number, q: number) => ({
      ...game(id, mid, [
        score(id, p, Team.NoTeam, 8000),
        score(id, q, Team.NoTeam, 3000),
      ]),
      teamType: TeamType.HeadToHead,
    });
    const t = {
      ...tournamentOf(
        match(10, [duel(1, 10, 1, 4), duel(2, 10, 2, 4)], [1, 2, 4]),
        match(20, [duel(3, 20, 2, 5), duel(4, 20, 3, 5)], [2, 3, 5]),
        match(30, [duel(5, 30, 1, 6), duel(6, 30, 7, 6)], [1, 7, 6])
      ),
      lobbySize: 1,
    };
    t.matches[2]!.verificationStatus = VerificationStatus.Rejected;
    const result = calculate(t);
    expect(playerMatchStat(result, 10, 1).teammateIds).toEqual([2]);
    expect(playerMatchStat(result, 20, 3).teammateIds).toEqual([2]);
    expect(
      result.playerTournamentStats.find((p) => p.playerId === 1)?.teammateIds
    ).toEqual([2, 3]);
    expect(
      result.playerTournamentStats.find((p) => p.playerId === 3)?.teammateIds
    ).toEqual([1, 2]);
    expect(result.playerTournamentStats.some((p) => p.playerId === 7)).toBe(
      false
    );
  });
  it('uses later verified opponents to settle disconnected pairs across a tournament', () => {
    const duel = (id: number, mid: number, p: number, q: number) => ({
      ...game(id, mid, [
        score(id, p, Team.NoTeam, 8000),
        score(id, q, Team.NoTeam, 3000),
      ]),
      teamType: TeamType.HeadToHead,
    });
    const t = {
      ...tournamentOf(
        match(10, [duel(1, 10, 1, 2), duel(2, 10, 3, 4)], [1, 2, 3, 4]),
        match(20, [duel(3, 20, 1, 3)], [1, 3])
      ),
      lobbySize: 1,
    };
    expect(playerMatchStat(calculate(t), 10, 1)).toMatchObject({
      teammateIds: [4],
      opponentIds: [2, 3],
      won: false,
    });
    t.matches[1]!.verificationStatus = VerificationStatus.Rejected;
    expect(
      new TournamentStatsCalculator().calculateAllStatistics(t)
    ).toMatchObject({ success: false, unresolvedMatchIds: [10] });
  });
  it('scores confirmed 1v1 rosters across substitutions without editing source teams', () => {
    const games = [
      {
        ...game(100, 10, [
          score(100, 1, Team.NoTeam, 7000),
          score(100, 3, Team.NoTeam, 4000),
        ]),
        teamType: TeamType.HeadToHead,
      },
      game(101, 10, [
        score(101, 2, Team.Blue, 8000),
        score(101, 4, Team.Blue, 4000),
      ]),
      {
        ...game(102, 10, [
          score(102, 2, Team.NoTeam, 2000),
          score(102, 3, Team.NoTeam, 5000),
        ]),
        teamType: TeamType.HeadToHead,
      },
    ];
    const series = {
      ...match(10, games, [1, 2, 3, 4]),
      rosterResolution: [
        [1, 2],
        [3, 4],
      ] as [number[], number[]],
    };
    const original = structuredClone(games);
    const result = calculate({ ...tournamentOf(series), lobbySize: 1 });
    const expectedRosters = [
      { matchId: 10, team: Team.NoTeam, roster: [1, 2], score: 2 },
      { matchId: 10, team: Team.NoTeam, roster: [3, 4], score: 1 },
    ];
    expect(result.matches[0]?.matchRosters).toEqual(expectedRosters);
    expect(playerMatchStat(result, 10, 2)).toMatchObject({
      teammateIds: [1],
      opponentIds: [3, 4],
      gamesWon: 1,
      gamesLost: 1,
      won: true,
    });
    expect(playerMatchStat(result, 10, 4)).toMatchObject({
      won: false,
      teammateIds: [3],
      opponentIds: [1, 2],
    });
    expect(games).toEqual(original);
  });

  it('stops before replacing tournament results when a rated HeadToHead match has ambiguous players', () => {
    const play = (id: number, a: number, b: number) => ({
      ...game(id, 10, [
        score(id, a, Team.NoTeam, 7000),
        score(id, b, Team.NoTeam, 6000),
      ]),
      teamType: TeamType.HeadToHead,
    });
    const t = tournamentOf(
      match(10, [play(100, 1, 2), play(101, 3, 4)], [1, 2, 3, 4]),
      match(
        11,
        [
          game(110, 11, [
            score(110, 5, Team.Red, 7000),
            score(110, 6, Team.Blue, 5000),
          ]),
        ],
        [5, 6]
      )
    );
    const result = new TournamentStatsCalculator().calculateAllStatistics({
      ...t,
      lobbySize: 1,
    });
    expect(result).toMatchObject({
      success: false,
      errorMessage: expect.stringContaining('match 10'),
    });
  });

  it('gives a tied game to neither team', () => {
    // Blue's score comes first in the tied game, as the database may return it.
    const tournament = tournamentOf(
      match(
        10,
        [
          game(100, 10, [
            score(100, 2, Team.Blue, 1_000_000),
            score(100, 1, Team.Red, 1_000_000),
          ]),
          game(101, 10, [
            score(101, 1, Team.Red, 600_000),
            score(101, 2, Team.Blue, 400_000),
          ]),
        ],
        [1, 2]
      )
    );

    const result = calculate(tournament);

    const rosterScores = Object.fromEntries(
      result.matches[0]!.matchRosters.map((roster) => [
        roster.team,
        roster.score,
      ])
    );
    expect(rosterScores).toEqual({ [Team.Red]: 1, [Team.Blue]: 0 });
    expect(playerMatchStat(result, 10, 1)).toMatchObject({
      gamesWon: 1,
      gamesLost: 0,
      won: true,
    });
    expect(playerMatchStat(result, 10, 2)).toMatchObject({
      gamesWon: 0,
      gamesLost: 1,
      won: false,
    });
    expect(playerTournamentStat(result, 2)).toMatchObject({
      matchesWon: 0,
      matchesLost: 1,
    });
  });

  it('counts a drawn match as neither a win nor a loss', () => {
    // A 1v1 that ends 1-1.
    const tournament = tournamentOf(
      match(
        10,
        [
          game(100, 10, [
            score(100, 1, Team.Red, 600_000),
            score(100, 2, Team.Blue, 400_000),
          ]),
          game(101, 10, [
            score(101, 1, Team.Red, 400_000),
            score(101, 2, Team.Blue, 600_000),
          ]),
        ],
        [1, 2]
      )
    );

    const result = calculate(tournament);

    for (const playerId of [1, 2]) {
      expect(playerMatchStat(result, 10, playerId).won).toBe(false);
      expect(playerTournamentStat(result, playerId)).toMatchObject({
        matchesPlayed: 1,
        matchesWon: 0,
        matchesLost: 0,
        matchWinRate: 0,
      });
    }
  });

  it('counts a loss for a player who did not win and played for a team that was beaten', () => {
    // Red and Blue draw 1-1, and No team wins no game. Player 3 plays for Red,
    // then for No team, as player profiles read it from the stored rosters.
    const tournament = tournamentOf(
      match(
        10,
        [
          game(100, 10, [
            score(100, 1, Team.Red, 600_000),
            score(100, 2, Team.Blue, 500_000),
          ]),
          game(101, 10, [
            score(101, 2, Team.Blue, 600_000),
            score(101, 3, Team.Red, 500_000),
            score(101, 4, Team.NoTeam, 400_000),
          ]),
          game(102, 10, [
            score(102, 1, Team.Red, 500_000),
            score(102, 3, Team.NoTeam, 400_000),
            score(102, 2, Team.Blue, 500_000),
          ]),
        ],
        [1, 2, 3, 4]
      )
    );

    const result = calculate(tournament);

    const rosterScores = Object.fromEntries(
      result.matches[0]!.matchRosters.map((roster) => [
        roster.team,
        roster.score,
      ])
    );
    expect(rosterScores).toEqual({
      [Team.Red]: 1,
      [Team.Blue]: 1,
      [Team.NoTeam]: 0,
    });
    expect(playerTournamentStat(result, 3)).toMatchObject({
      matchesWon: 0,
      matchesLost: 1,
    });
    expect(playerTournamentStat(result, 1)).toMatchObject({
      matchesWon: 0,
      matchesLost: 0,
    });
  });
});
