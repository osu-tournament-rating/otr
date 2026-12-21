import { describe, expect, it } from 'bun:test';
import { Team, TeamType, VerificationStatus } from '@otr/core/osu';

import type { Game, MatchDetail } from '@/lib/orpc/schema/match';
import {
  calculateHighlightStats,
  duelParticipants,
  formatAverage,
  formatMatchCost,
  processMatchStatistics,
} from '../MatchStatsUtils';
import { buildTeamScoreChartData } from '../MatchTeamScoresChart';

function createMatch(): MatchDetail {
  return {
    players: [
      {
        id: 10,
        osuId: 100,
        username: 'Red player',
      },
      {
        id: 20,
        osuId: 200,
        username: 'Blue player',
      },
    ],
    playerMatchStats: [
      {
        id: 1,
        playerId: 10,
        matchId: 50,
        won: false,
        gamesWon: 6,
        gamesLost: 7,
        gamesPlayed: 13,
        averageScore: 400_000,
        averageAccuracy: 0.97,
        averageMisses: 3,
        averagePlacement: 1.8,
        matchCost: 1.1,
        teammateIds: [],
        opponentIds: [20],
      },
      {
        id: 2,
        playerId: 20,
        matchId: 50,
        won: true,
        gamesWon: 7,
        gamesLost: 6,
        gamesPlayed: 13,
        averageScore: 425_000,
        averageAccuracy: 0.95,
        averageMisses: 4,
        averagePlacement: 1.6,
        matchCost: 1.3,
        teammateIds: [],
        opponentIds: [10],
      },
    ],
    ratingAdjustments: [
      {
        playerId: 10,
        ratingBefore: 1_400,
        ratingAfter: 1_410,
        ratingDelta: 10,
        volatilityBefore: 100,
        volatilityAfter: 95,
        volatilityDelta: -5,
      },
      {
        playerId: 20,
        ratingBefore: 1_490,
        ratingAfter: 1_500,
        ratingDelta: 10,
        volatilityBefore: 90,
        volatilityAfter: 85,
        volatilityDelta: -5,
      },
    ],
    rosters: [
      { id: 1, roster: [10], team: Team.Red, score: 6 },
      { id: 2, roster: [20], team: Team.Blue, score: 7 },
    ],
    winRecord: {
      matchId: 50,
      isTied: false,
      loserRoster: [10],
      winnerRoster: [20],
      loserPoints: 6,
      winnerPoints: 7,
      loserTeam: Team.Red,
      winnerTeam: Team.Blue,
    },
    games: [
      { verificationStatus: VerificationStatus.PreVerified },
      {
        verificationStatus: VerificationStatus.Verified,
        scores: [
          { verificationStatus: VerificationStatus.Verified },
          { verificationStatus: VerificationStatus.Verified },
        ],
      },
    ],
  } as unknown as MatchDetail;
}

describe('match statistics processing', () => {
  it('joins player, rating, match cost, and roster team data', () => {
    const match = createMatch();
    const players = processMatchStatistics(match, match.players);

    expect(players).toHaveLength(2);
    expect(players[0]).toMatchObject({
      playerId: 10,
      team: 'red',
      matchCost: 1.1,
      won: false,
      ratingBefore: 1_400,
      ratingAfter: 1_410,
      ratingDelta: 10,
    });
    expect(players[1]).toMatchObject({
      playerId: 20,
      team: 'blue',
      matchCost: 1.3,
      won: true,
    });
  });

  it('builds a stable six-card summary from verified match data', () => {
    const match = createMatch();
    const players = processMatchStatistics(match, match.players);
    const summary = calculateHighlightStats(players, match);

    expect(summary).toHaveLength(6);
    expect(summary[0]).toMatchObject({
      id: 'match-result',
      value: '6–7',
      sublabel: 'Blue wins',
    });
    expect(summary.find((stat) => stat.id === 'rated-games')?.value).toBe('1');
    expect(summary.find((stat) => stat.id === 'average-rating')).toMatchObject({
      label: 'Average rating',
      value: '1,455',
      icon: 'TrendingUp',
    });
    expect(summary.find((stat) => stat.id === 'match-cost')).toMatchObject({
      value: '1.30',
      player: { id: 20, username: 'Blue player' },
    });
  });

  it('excludes games with only one verified player from the rated count and chart', () => {
    const match = createMatch();
    const partial = {
      verificationStatus: VerificationStatus.Verified,
      scores: [
        {
          team: Team.Red,
          playerId: 10,
          score: 2000,
          verificationStatus: VerificationStatus.Verified,
        },
        {
          team: Team.Blue,
          playerId: 20,
          score: 1000,
          verificationStatus: VerificationStatus.Rejected,
        },
      ],
    } as Game;
    match.games.push(partial);
    const summary = calculateHighlightStats(
      processMatchStatistics(match, match.players),
      match
    );
    expect(summary.find((s) => s.id === 'rated-games')?.value).toBe('1');
    expect(buildTeamScoreChartData([partial])).toEqual([]);
  });

  it('identifies a mixed pair before the weekly run creates match rosters', () => {
    const game = (teamType: TeamType, team: Team) => ({
      teamType,
      verificationStatus: VerificationStatus.Verified,
      scores: [20, 10].map((playerId) => ({
        playerId,
        team,
        verificationStatus: VerificationStatus.Verified,
      })),
    });
    const match = {
      ...createMatch(),
      rosters: [],
      tournament: {
        id: 1,
        name: 'Cup',
        abbreviation: 'TT',
        ruleset: 0,
        lobbySize: 1,
      },
      games: [
        game(TeamType.HeadToHead, Team.NoTeam),
        game(TeamType.TeamVs, Team.Blue),
      ],
    } as unknown as MatchDetail;
    expect(duelParticipants(match)).toEqual([
      { id: 10, name: 'Red player' },
      { id: 20, name: 'Blue player' },
    ]);
    match.tournament!.lobbySize = 2;
    expect(duelParticipants(match)).toBeUndefined();
  });

  it('shows neutral roster names and scores for rotating opponents', () => {
    const match = createMatch();
    match.rosters = [
      { id: 1, team: Team.NoTeam, roster: [10, 30], score: 6 },
      { id: 2, team: Team.NoTeam, roster: [20, 40], score: 7 },
    ];
    match.winRecord = {
      ...match.winRecord!,
      winnerTeam: Team.NoTeam,
      loserTeam: Team.NoTeam,
      winnerRoster: [20, 40],
      loserRoster: [10, 30],
    };
    const stats = processMatchStatistics(match, match.players);
    expect(stats.map((s) => s.side)).toEqual(['Team 1', 'Team 2']);
    expect(calculateHighlightStats(stats, match)[0]).toMatchObject({
      value: '7–6',
      sublabel: 'Team 2 wins',
    });
    const pair = duelParticipants(match)!;
    expect(pair.map((p) => p.name)).toEqual(['Team 1', 'Team 2']);
    const games = [
      {
        verificationStatus: VerificationStatus.Verified,
        scores: [
          {
            playerId: 30,
            score: 3000,
            team: Team.NoTeam,
            verificationStatus: VerificationStatus.Verified,
          },
          {
            playerId: 20,
            score: 2000,
            team: Team.NoTeam,
            verificationStatus: VerificationStatus.Verified,
          },
        ],
      },
    ] as Game[];
    expect(
      buildTeamScoreChartData(games, [pair[0].ids!, pair[1].ids!])
    ).toMatchObject([{ firstScore: 3000, secondScore: 2000, winner: 'first' }]);
  });

  it('does not invent a winner when no usable win record exists', () => {
    const match = createMatch();
    match.winRecord = null;
    match.rosters = [{ id: 1, roster: [10, 20], team: Team.NoTeam, score: 13 }];
    match.playerMatchStats = match.playerMatchStats.map((stats) => ({
      ...stats,
      won: true,
      gamesWon: stats.gamesPlayed,
      gamesLost: 0,
    }));

    const players = processMatchStatistics(match, match.players);
    const summary = calculateHighlightStats(players, match);

    expect(players.every((player) => !player.won)).toBe(true);
    expect(summary[0]).toMatchObject({
      value: '—',
      sublabel: 'Result unavailable',
    });
  });

  it('does not label tied players as winners', () => {
    const match = createMatch();
    match.winRecord = {
      ...match.winRecord!,
      isTied: true,
      winnerRoster: [10, 20],
      winnerPoints: 6,
      loserPoints: 6,
    };

    const players = processMatchStatistics(match, match.players);
    const summary = calculateHighlightStats(players, match);

    expect(players.every((player) => !player.won)).toBe(true);
    expect(summary[0].sublabel).toBe('Draw');
  });
});

describe('team score chart data', () => {
  it('plots neutral opponents by identity across TeamVs color swaps', () => {
    const point = (playerId: number, team: Team, score: number) => ({
      playerId,
      team,
      score,
      verificationStatus: VerificationStatus.Verified,
    });
    const games = [
      [point(10, Team.NoTeam, 4000), point(20, Team.NoTeam, 6000)],
      [point(20, Team.Blue, 5000), point(10, Team.Red, 8000)],
      [point(10, Team.Blue, 7000), point(20, Team.Red, 2000)],
      [point(20, Team.Blue, 9000), point(10, Team.Blue, 9000)],
    ].map((scores) => ({
      verificationStatus: VerificationStatus.Verified,
      scores,
    })) as unknown as Game[];
    const points = buildTeamScoreChartData(games, [10, 20]);
    expect(points.map((p) => p.scoreDifference)).toEqual([
      -2000, 3000, 5000, 0,
    ]);
  });
  it('uses only verified games and scores while preserving game numbering', () => {
    const games = [
      {
        verificationStatus: VerificationStatus.PreVerified,
        scores: [],
      },
      {
        verificationStatus: VerificationStatus.Verified,
        scores: [
          {
            team: Team.Red,
            score: 400_000,
            verificationStatus: VerificationStatus.Verified,
          },
          {
            team: Team.Red,
            score: 999_999,
            verificationStatus: VerificationStatus.Rejected,
          },
          {
            team: Team.Blue,
            score: 350_000,
            verificationStatus: VerificationStatus.Verified,
          },
        ],
        beatmap: null,
        mods: 0,
      },
      {
        verificationStatus: VerificationStatus.Verified,
        scores: [
          {
            team: Team.NoTeam,
            score: 500_000,
            verificationStatus: VerificationStatus.Verified,
          },
        ],
        beatmap: null,
        mods: 0,
      },
    ] as unknown as Game[];

    expect(buildTeamScoreChartData(games)).toEqual([
      {
        mapNumber: 2,
        mapLabel: '2',
        firstScore: 400_000,
        secondScore: 350_000,
        winner: 'first',
        beatmapTitle: 'Unknown title',
        beatmapArtist: 'Unknown artist',
        beatmapDifficulty: 'Unknown difficulty',
        mods: 'NM',
        scoreDifference: 50_000,
      },
    ]);
  });
});

describe('stat formatting', () => {
  it('writes match costs with two decimals and averages with one', () => {
    expect(formatMatchCost(1.3)).toBe('1.30');
    expect(formatMatchCost(1.305)).toBe('1.31');
    expect(formatAverage(8.24)).toBe('8.2');
    expect(formatAverage(1_234.56)).toBe('1,234.6');
  });

  it('labels the summary in sentence case', () => {
    const match = createMatch();
    const players = processMatchStatistics(match, match.players);
    const labels = calculateHighlightStats(players, match).map(
      (stat) => stat.label
    );

    expect(labels).toEqual([
      'Match result',
      'Players',
      'Rated games',
      'Average rating',
      'Top match cost',
      'Top accuracy',
    ]);
  });
});
