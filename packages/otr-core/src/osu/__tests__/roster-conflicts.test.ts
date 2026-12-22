import { describe, expect, it } from 'bun:test';
import { Team, TeamType } from '../enums';
import { findRosterConflicts } from '../roster-conflicts';

const play = (id: number, ...players: number[]) => ({
  id,
  teamType: TeamType.HeadToHead,
  scores: players.map((playerId) => ({
    playerId,
    score: 1000,
    team: Team.NoTeam,
  })),
});

describe('roster conflicts', () => {
  it('names the one game that puts teammates against each other', () => {
    // 1 and 2 face 3 and 4 in every game but the last.
    const games = [
      play(10, 1, 3),
      play(11, 2, 4),
      play(12, 1, 4),
      play(13, 2, 3),
      play(14, 3, 4),
    ];
    expect(findRosterConflicts(games)).toEqual({
      sides: [
        [1, 2],
        [3, 4],
      ],
      gameIds: [14],
      minimum: 1,
    });
  });

  it('lists every conflicting game in play order, including repeats of one pair', () => {
    const games = [
      play(20, 4, 3),
      play(21, 1, 3),
      play(22, 1, 3),
      play(30, 1, 3),
      play(23, 1, 4),
      play(24, 1, 4),
      play(25, 1, 4),
      play(26, 2, 3),
      play(27, 2, 4),
      play(28, 2, 1),
      play(29, 3, 4),
    ];
    expect(findRosterConflicts(games)).toEqual({
      sides: [
        [1, 2],
        [3, 4],
      ],
      gameIds: [20, 28, 29],
      minimum: 3,
    });
  });

  it('lists every candidate and places nobody when the games disagree evenly', () => {
    const games = [play(1, 1, 2), play(2, 2, 3), play(3, 3, 1)];
    expect(findRosterConflicts(games)).toEqual({
      sides: [[], []],
      gameIds: [1, 2, 3],
      minimum: 1,
    });
  });

  it('places the players around the conflict, not a larger unrelated group', () => {
    const games = [
      play(7, 11, 12),
      play(8, 12, 13),
      play(9, 13, 14),
      play(10, 14, 15),
      play(2, 1, 3),
      play(3, 1, 4),
      play(4, 2, 3),
      play(5, 2, 4),
      play(6, 3, 4),
    ];
    expect(findRosterConflicts(games)).toMatchObject({
      sides: [
        [1, 2],
        [3, 4],
      ],
      gameIds: [6],
    });
  });

  it('flags games without exactly two players and leaves them out of the split', () => {
    expect(
      findRosterConflicts([play(1, 1, 2), play(2, 1, 2, 3), play(3, 1, 2)])
    ).toEqual({ sides: [[1], [2]], gameIds: [2], minimum: 1 });
    expect(findRosterConflicts([play(1, 1, 2, 3)])).toEqual({
      sides: [[], []],
      gameIds: [1],
      minimum: 1,
    });
  });

  it('gives up past 16 players', () => {
    const chain = (length: number) =>
      Array.from({ length: length - 1 }, (_, i) => play(i, i + 1, i + 2));
    expect(findRosterConflicts(chain(16))?.minimum).toBe(0);
    expect(findRosterConflicts(chain(17))).toBeNull();
  });
});
