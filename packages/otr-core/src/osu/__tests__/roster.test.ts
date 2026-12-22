import { describe, it, expect } from 'bun:test';
import {
  GameRejectionReason,
  ScoreRejectionReason,
  Team,
  TeamType,
  VerificationStatus,
} from '../enums';
import {
  rosterComponents,
  validRosters,
  scoreRosters,
  rosterGames,
  normalizeRosters,
  swapRosterSide,
} from '../roster';

const play = (id: number, a: number, b: number, scores = [5000, 2000]) => ({
  id,
  teamType: TeamType.HeadToHead,
  verificationStatus: VerificationStatus.Verified,
  rejectionReason: 0,
  scores: [a, b].map((playerId, index) => ({
    playerId,
    score: scores[index]!,
    team: Team.NoTeam,
    verificationStatus: VerificationStatus.Verified,
  })),
});
describe('fixed match rosters', () => {
  it('propagates opposition through substitutes and keeps unrelated groups separate', () => {
    const games = [play(3, 7, 4), play(1, 2, 4), play(2, 2, 6), play(4, 9, 8)];
    expect(rosterComponents(games)).toEqual([
      [
        [2, 7],
        [4, 6],
      ],
      [[8], [9]],
    ]);
    expect(
      normalizeRosters([
        [6, 4, 9],
        [8, 7, 2],
      ])
    ).toEqual([
      [2, 7, 8],
      [4, 6, 9],
    ]);
  });
  it('swaps a player together with everyone their opponents fix in place', () => {
    // 1 faced 2, and 3 faced 4 then 5: two groups that can pair either way.
    const games = [play(1, 1, 2), play(2, 3, 4), play(3, 3, 5)];
    const swap = swapRosterSide(
      games,
      [
        [1, 3],
        [2, 4, 5],
      ],
      4
    );
    expect(swap!.sides).toEqual([
      [1, 4, 5],
      [2, 3],
    ]);
    expect(swap!.moved.sort()).toEqual([3, 4, 5]);
  });
  it('has no swap for connected players, absent players or a split the games contradict', () => {
    const connected = [play(1, 1, 2), play(2, 1, 3)];
    expect(swapRosterSide(connected, [[1], [2, 3]], 2)).toBeNull();
    const games = [play(1, 1, 2), play(2, 3, 4)];
    expect(
      swapRosterSide(
        games,
        [
          [1, 3],
          [2, 4],
        ],
        9
      )
    ).toBeNull();
    expect(
      swapRosterSide(
        games,
        [
          [1, 2],
          [3, 4],
        ],
        1
      )
    ).toBeNull();
  });
  it('rejects odd cycles, incomplete maps and repeated players', () => {
    expect(
      rosterComponents([play(1, 1, 2), play(2, 2, 3), play(3, 3, 1)])
    ).toBeNull();
    expect(rosterComponents([play(1, 1, 1)])).toBeNull();
    expect(rosterComponents([{ ...play(1, 1, 2), scores: [] }])).toBeNull();
  });
  it('only accepts an exact partition of the active players', () => {
    const games = [play(1, 1, 2), play(2, 1, 3)];
    expect(validRosters(games, [[1], [2, 3]])).toBe(true);
    expect(validRosters(games, [[1, 3], [2]])).toBe(false);
    expect(validRosters(games, [[1], [2]])).toBe(false);
    expect(
      validRosters(games, [
        [1, 1],
        [2, 3],
      ])
    ).toBe(false);
    expect(
      validRosters(games, [
        [1, 4],
        [2, 3],
      ])
    ).toBe(false);
    expect(
      validRosters(games, [
        [1, 2],
        [2, 3],
      ])
    ).toBe(false);
    expect(validRosters([], [[], []])).toBe(false);
  });
  it('counts all games for the active side and no point on tied maps', () => {
    const games = [
      play(1, 1, 3),
      play(2, 3, 2, [2, 5]),
      play(3, 2, 4, [4, 4]),
      play(4, 1, 4, [3, 5]),
    ];
    expect(
      scoreRosters(games, [
        [1, 2],
        [3, 4],
      ])
    ).toEqual({ first: 2, second: 1, ties: 1 });
  });
  it('requires an eligible pair even when the game is held for a roster decision', () => {
    const held = {
      ...play(1, 1, 2),
      verificationStatus: VerificationStatus.PreRejected,
      rejectionReason: GameRejectionReason.FailedTeamVsConversion,
    };
    const extra = { ...held.scores[0]!, playerId: 3 };
    const excluded = {
      ...extra,
      verificationStatus: VerificationStatus.PreRejected,
      rejectionReason: ScoreRejectionReason.RejectedGame,
    };
    const candidates = rosterGames([
      { ...held, scores: [...held.scores, excluded] },
      { ...held, id: 2, scores: [...held.scores, extra] },
      { ...held, id: 3, rejectionReason: GameRejectionReason.RejectedMatch },
      { ...held, id: 4, rejectionReason: GameRejectionReason.BeatmapNotPooled },
    ]);
    expect(candidates).toEqual([held]);
    expect(rosterGames([held], true)).toEqual([]);
  });

  it('keeps only eligible players and includes games held solely for roster issues', () => {
    const good = play(1, 1, 2);
    const held = {
      ...play(2, 1, 3),
      verificationStatus: VerificationStatus.PreRejected,
      rejectionReason: GameRejectionReason.FailedTeamVsConversion,
    };
    const ref = {
      ...good.scores[0]!,
      playerId: 99,
      verificationStatus: VerificationStatus.PreRejected,
    };
    const candidates = rosterGames([
      { ...good, scores: [...good.scores, ref] },
      held,
      {
        ...held,
        id: 3,
        rejectionReason: held.rejectionReason | GameRejectionReason.InvalidMods,
      },
      { ...held, id: 4, verificationStatus: VerificationStatus.Rejected },
    ]);
    expect(candidates).toEqual([good, held]);
  });
});
