import { describe, expect, it } from 'bun:test';
import { Team, TeamType } from '../enums';
import { inferTournament, type SeriesEvidence } from '../inference';

const play = (a: number, b: number, tv = false) => ({
  teamType: tv ? TeamType.TeamVs : TeamType.HeadToHead,
  scores: [
    { playerId: a, team: tv ? Team.Red : Team.NoTeam, score: 1 },
    { playerId: b, team: tv ? Team.Blue : Team.NoTeam, score: 2 },
  ],
});
const match = (id: number, ...pairs: number[][]): SeriesEvidence => ({
  id,
  games: pairs.map((p) => play(p[0]!, p[1]!)),
});
const gap = match(1, [1, 2], [3, 4]);

describe('tournament-wide 1v1 rosters', () => {
  it('uses a common opponent only within a match and links a returning substitute through earlier teammates', () => {
    const result = inferTournament([
      match(1, [1, 10], [2, 10]),
      match(2, [2, 11]),
      match(3, [1, 12], [3, 12]),
      match(4, [4, 10]),
    ]);
    expect(result.groups).toEqual([[1, 2, 3], [4], [10], [11], [12]]);
    expect(result.matches.get(3)?.sides).toEqual([[1, 3], [12]]);
    expect(result.matches.get(4)?.sides).toEqual([[4], [10]]);
  });
  it('keeps both orientations possible until opposition in a different lobby rules one out', () => {
    expect(inferTournament([gap]).matches.get(1)).toMatchObject({
      status: 'ambiguous',
      sides: null,
    });
    const result = inferTournament([gap, match(2, [1, 3])]);
    expect(result.matches.get(1)).toMatchObject({
      status: 'tournament',
      sides: [
        [1, 4],
        [2, 3],
      ],
    });
    expect(result.groups).toEqual([
      [1, 4],
      [2, 3],
    ]);
  });
  it('uses a recorded maximum across matches, never assuming one for an unknown field', () => {
    const samples = [gap, match(2, [1, 5], [7, 5]), match(3, [3, 6], [8, 6])];
    expect(inferTournament(samples).matches.get(1)?.sides).toBeNull();
    expect(inferTournament(samples, 3).matches.get(1)?.sides).toEqual([
      [1, 4],
      [2, 3],
    ]);
    expect(inferTournament(samples, 2).matches.get(1)?.status).toBe('conflict');
  });
  it('finds matches forced only by the joint constraints, preserving a separate ambiguous series', () => {
    // First split pairs 1 with either 3 or 4. Second pairs 1 with 3 or 5.
    // 3 vs 4 and 3 vs 5 force consistent choices. 4 vs 5 excludes two negatives.
    const data = [
      gap,
      match(2, [1, 6], [3, 5]),
      match(3, [4, 5]),
      match(4, [7, 8], [9, 10]),
    ];
    const result = inferTournament(data);
    expect(result.matches.get(1)?.sides).toEqual([
      [1, 3],
      [2, 4],
    ]);
    expect(result.matches.get(2)?.sides).toEqual([
      [1, 3],
      [5, 6],
    ]);
    expect(result.matches.get(4)?.status).toBe('ambiguous');
  });
  it('accepts a confirmed split as an anchor and keeps native colors on a separate match', () => {
    const samples: SeriesEvidence[] = [
      {
        ...gap,
        decision: [
          [1, 3],
          [2, 4],
        ],
      },
      match(2, [1, 5], [3, 6]),
      { id: 3, games: [play(1, 7, true), play(3, 8, true)] },
    ];
    const before = structuredClone(samples);
    const result = inferTournament(samples, 3);
    expect(result.matches.get(2)?.sides).toEqual([
      [1, 3],
      [5, 6],
    ]);
    expect(result.matches.get(3)).toMatchObject({
      native: true,
      sides: [
        [1, 3],
        [7, 8],
      ],
    });
    expect(samples).toEqual(before);
  });
  it('never treats an unobserved color flip as stronger than fixed teammates across earlier matches', () => {
    const native = { id: 3, games: [play(1, 2, true), play(4, 3, true)] };
    const sample = [match(1, [1, 5], [3, 5]), match(2, [2, 6], [4, 6]), native];
    const before = structuredClone(sample);
    expect(inferTournament(sample).matches.get(3)).toMatchObject({
      status: 'tournament',
      native: false,
      sides: [
        [1, 3],
        [2, 4],
      ],
    });
    expect(inferTournament([native]).matches.get(3)).toMatchObject({
      status: 'native',
      native: true,
      sides: [
        [1, 4],
        [2, 3],
      ],
    });
    expect(sample).toEqual(before);
  });
  it('recovers a switched TeamVs series by identity and ignores points, slots and titles', () => {
    const games = [play(1, 3, true), play(4, 2, true), play(1, 4, true)];
    const input = { id: 1, name: '(misleading) vs (title)', games };
    const expected: [number[], number[]] = [
      [1, 2],
      [3, 4],
    ];
    expect(inferTournament([input]).matches.get(1)).toMatchObject({
      sides: expected,
      native: false,
    });
    for (const g of games) {
      g.scores.reverse();
      g.scores[0]!.score = -10000;
    }
    const reordered = { ...input, games: games.reverse(), name: 'changed' };
    expect(inferTournament([reordered]).matches.get(1)?.sides).toEqual(
      expected
    );
  });
  it('does not silently repair incomplete games, odd cycles, same-color-only play or a stale decision', () => {
    const colored = play(6, 7, true);
    colored.scores[0]!.team = Team.Blue;
    const r = inferTournament([
      match(1, [1, 2], [2, 3], [3, 1]),
      { id: 2, games: [colored] },
      { ...match(3, [8, 9]), decision: [[8, 10], [9]] },
      { id: 4, games: [{ ...colored, scores: [colored.scores[0]!] }] },
    ]);
    expect([...r.matches.values()].map((m) => m.status).sort()).toEqual([
      'conflict',
      'invalid',
      'invalid',
      'unconfirmed',
    ]);
  });
  it('keeps confirmed decisions and inferred teammates from overriding direct opponents', () => {
    const result = inferTournament([
      {
        ...gap,
        decision: [
          [1, 3],
          [2, 4],
        ],
      },
      match(2, [1, 3]),
      match(3, [6, 7], [8, 7]),
    ]);
    expect(result.matches.get(1)?.status).toBe('conflict');
    expect(result.matches.get(2)?.sides).toEqual([[1], [3]]);
    expect(result.matches.get(3)?.sides).toEqual([[6, 8], [7]]);
  });
  it('does not use native tag scores as evidence to resolve a different format', () => {
    const tag = {
      id: 2,
      games: [play(1, 7, true), play(3, 7, true)].map((g) => ({
        ...g,
        teamType: TeamType.TagTeamVs,
      })),
    };
    const result = inferTournament([gap, tag]);
    expect(result.matches.get(1)?.status).toBe('ambiguous');
    expect(result.groups).toEqual([[1], [2], [3], [4]]);
  });
  it('fails closed if proving a unique split exceeds the search budget', () => {
    const games = Array.from({ length: 180 }, (_, i) =>
      play(i * 2 + 1, i * 2 + 2)
    );
    expect(inferTournament([{ id: 1, games }]).matches.get(1)).toMatchObject({
      status: 'limit',
      sides: null,
    });
  });
});
