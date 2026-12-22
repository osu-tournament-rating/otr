import { describe, expect, it } from 'bun:test';
import { Team, TeamType, VerificationStatus } from '@otr/core/osu';
import { compare } from '../evidence';
import { edit, converted, missing, match, original, stamp } from './fixtures';

describe('historical 1v1 evidence', () => {
  it('uses the last real transition and pairs each score with its own event', () => {
    const g = converted();
    g.edits.unshift(edit({ at: stamp - 2, attributed: true }));
    g.edits.push(edit({ at: stamp + 1, before: '2' }));
    expect(compare(match(g)).changes).toEqual([
      {
        game: 10,
        osuGame: 110,
        modeAudit: 20,
        evidence: 'event',
        supportingGames: [],
        scores: [
          { score: 100, player: 100, osuPlayer: 300, team: 1, teamAudit: 50 },
          { score: 101, player: 101, osuPlayer: 301, team: 2, teamAudit: 51 },
        ],
      },
    ]);
    g.scores[0]!.edits[0]!.event = 'mismatch';
    expect(compare(match(g)).changes).toEqual([]);
    g.edits.push(edit({ id: 30, before: '2', after: '0', at: stamp + 2 }));
    expect(compare(match(g), original(g)).changes).toEqual([]);
  });
  it('does not mistake a fetch or an untagged post-retirement event for conversion', () => {
    const g = converted();
    g.edits[0]!.fetched = true;
    expect(compare(match(g)).changes).toEqual([]);
    g.edits[0]!.fetched = false;
    for (const row of [g, ...g.scores])
      row.edits[0]!.at = Date.UTC(2026, 11, 22) * 1000;
    expect(compare(match(g)).changes).toEqual([]);
    expect(compare({ ...match(g), isLazer: true }).changes).toEqual([]);
  });
  it('keeps an original TeamVs creation even after a full conversion sequence', () => {
    const g = converted();
    g.edits.unshift(
      edit({ created: true, at: stamp - 1000, before: null }),
      edit({ at: stamp - 100, before: '2', after: '0', attributed: true })
    );
    expect(compare(match(g)).held).toEqual([{ game: 10, reason: 'native' }]);
    g.edits.shift();
    expect(compare(match(g)).held).toEqual([{ game: 10, reason: 'admin' }]);
    g.edits.shift();
    g.scores[0]!.edits.unshift(
      edit({ created: true, at: stamp - 1000, before: null, after: '1' })
    );
    expect(compare(match(g)).changes).toEqual([]);
  });
  it('ignores apparent conversions outside two-player lobbies and already neutral games', () => {
    const g = converted();
    expect(compare({ ...match(g), lobbySize: 2 }).changes).toEqual([]);
    expect(compare(match({ ...g, mode: TeamType.HeadToHead })).changes).toEqual(
      []
    );
  });
  it('requires the legacy clock window and a single complementary change before 50 ms', () => {
    const g = converted();
    g.edits[0]!.event = null;
    for (const score of g.scores) score.edits[0]!.event = null;
    expect(compare(match(g)).changes[0]?.evidence).toBe('timestamp');
    const e = g.scores[1]!.edits[0]!;
    e.at = stamp + 49_999;
    expect(compare(match(g)).changes[0]?.evidence).toBe('legacy-offset');
    g.scores[1]!.created = null;
    expect(compare(match(g)).changes).toEqual([]);
    g.scores[1]!.created = stamp;
    e.at = stamp + 50_000;
    expect(compare(match(g)).changes).toEqual([]);
    e.at = stamp + 1;
    g.scores[1]!.edits.push({ ...e, id: 321 });
    expect(compare(match(g)).changes).toEqual([]);
    g.scores[1]!.edits.pop();
    for (const row of [g, ...g.scores]) row.edits[0]!.at += 100 * 86400e6;
    expect(compare(match(g)).changes).toEqual([]);
  });
  it('corroborates missing creation times with earlier ownership audits or original plays', () => {
    const g = converted();
    g.edits[0]!.event = null;
    for (const s of g.scores) {
      s.created = null;
      s.edits = [
        edit({
          event: null,
          before: null,
          after: null,
          movedFrom: '0',
          movedTo: '10',
          at: stamp - 300,
        }),
        edit({ event: null, after: String(s.team), at: stamp + 10 }),
      ];
    }
    expect(compare(match(g)).changes[0]?.evidence).toBe('legacy-offset');
    for (const s of g.scores) s.edits[0]!.at = stamp + 1500;
    expect(compare(match(g)).changes).toEqual([]);
    expect(compare(match(g), original(g)).changes[0]?.evidence).toBe(
      'legacy-link'
    );
    g.scores[1]!.edits[1]!.at = stamp + 100_000;
    expect(compare(match(g), original(g)).changes).toEqual([]);
  });
  it('keeps decisions, user swaps and tracked source fields even when a cache agrees', () => {
    const g = converted();
    const src = original(g);
    g.edits[0]!.attributed = true;
    expect(compare(match(g), src).held).toEqual([
      { game: g.id, reason: 'admin' },
    ]);
    g.edits[0]!.attributed = false;
    g.scores[0]!.locked = true;
    expect(compare(match(g), src).held).toEqual([
      { game: g.id, reason: 'protected' },
    ]);
    g.scores[0]!.locked = false;
    g.scores[0]!.edits.push(
      edit({ id: 75, at: stamp + 1, before: '1', attributed: true })
    );
    expect(compare(match(g), src).changes).toEqual([]);
  });
  it('never infers the original mode from colors, title, players or verification', () => {
    const g = missing(),
      src = original(g);
    expect(compare(match(g)).held).toEqual([{ game: 10, reason: 'missing' }]);
    expect(compare({ ...match(g), isLazer: true }, src).changes).toEqual([]);
    src.games.get(110)!.team_type = 'team-vs';
    expect(compare(match(g), src).held).toEqual([
      { game: 10, reason: 'native' },
    ]);
    g.edits = [edit({ created: true, before: null })];
    expect(compare(match(g), original(g)).changes).toEqual([]);
  });
  it('uses only retained scores, keeps source-only players out and refuses mismatched identities', () => {
    const g = missing(),
      src = original(g),
      play = src.games.get(110)!;
    play.scores.push({ user_id: 901, match: { team: 'none' } });
    expect(compare(match(g), src).changes[0]).toMatchObject({
      evidence: 'cache-subset',
      scores: [{ score: 100 }, { score: 101 }],
    });
    play.scores[0]!.match!.team = 'red';
    expect(compare(match(g), src).changes).toEqual([]);
    play.scores[0]!.match!.team = 'none';
    play.scores[1]!.user_id = 902;
    expect(compare(match(g), src).changes).toEqual([]);
    play.scores[1]!.user_id = 301;
    play.beatmap_id = 999;
    expect(compare(match(g), src).changes).toEqual([]);
  });
  it('requires three corroborating maps with matching players and sides when both map IDs are absent', () => {
    const gs = [10, 11, 12, 13].map(missing),
      g = gs[0]!;
    g.beatmap = null;
    const src = original(...gs);
    src.games.get(110)!.beatmap_id = 0;
    expect(
      compare(match(...gs.slice(0, 3)), src).changes.map((c) => c.game)
    ).toEqual([11, 12]);
    expect(compare(match(...gs), src).changes[0]).toMatchObject({
      game: 10,
      evidence: 'cache-peers',
      supportingGames: [111, 112, 113],
    });
    gs[3]!.scores.reverse();
    gs[3]!.scores[0]!.team = Team.Blue;
    expect(compare(match(...gs), src).changes.map((c) => c.game)).toEqual([
      11, 12,
    ]);
  });
  it('records an old zero link only after corroboration and requires both plays for a merge', () => {
    const g = converted(),
      src = original(g);
    const move = edit({
      id: 77,
      at: stamp + 1,
      attributed: true,
      movedFrom: '0',
      movedTo: '10',
      before: null,
      after: null,
    });
    g.scores[0]!.edits.push(move);
    expect(compare(match(g)).changes).toEqual([]);
    expect(compare(match(g), src).changes[0]?.evidence).toBe('legacy-link');
    move.movedFrom = '12';
    expect(compare(match(g), src).changes).toEqual([]);
    const base = src.games.get(110)!;
    const removed = base.scores.shift()!;
    src.games.set(112, { ...base, id: 112, scores: [removed] });
    expect(compare(match(g), src).changes[0]).toMatchObject({
      evidence: 'merged-play',
      supportingGames: [112],
    });
    src.games.get(112)!.team_type = 'team-vs';
    expect(compare(match(g), src).changes).toEqual([]);
  });
  it('does not count rejected extras or alter an existing neutral score', () => {
    const g = converted();
    g.scores.push({
      ...g.scores[0]!,
      id: 200,
      playerId: 400,
      osuPlayerId: 500,
      team: Team.NoTeam,
      status: VerificationStatus.Rejected,
      edits: [],
    });
    const result = compare(match(g));
    expect(result.changes[0]?.scores).toHaveLength(2);
    expect(result.rosterIssue).toBe(false);
    const other = converted(11);
    other.scores[1]!.playerId = 999;
    expect(compare(match(g, other)).rosterIssue).toBe(true);
  });
});
