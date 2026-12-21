import { Team, TeamType, VerificationStatus } from '@otr/core/osu';
import type { Edit, Game, Match, Source } from '../types';

export const stamp = Date.parse('2025-07-01T00:00:00Z') * 1000;
export const edit = (fields: Partial<Edit> = {}): Edit => ({
  id: 20,
  at: stamp,
  event: '567',
  attributed: false,
  before: '0',
  after: '2',
  created: false,
  movedFrom: null,
  movedTo: null,
  identityChange: false,
  ...fields,
});
export function converted(id = 10): Game {
  return {
    id,
    osuId: id + 100,
    beatmap: id + 200,
    mode: TeamType.TeamVs,
    status: VerificationStatus.Verified,
    updated: '2025-06-01 00:00:00',
    version: 'game',
    locked: false,
    edits: [edit()],
    scores: [Team.Blue, Team.Red].map((team, i) => ({
      id: id * 10 + i,
      playerId: 100 + i,
      osuPlayerId: 300 + i,
      team,
      status: VerificationStatus.Verified,
      updated: '2025-06-01 00:00:00',
      created: stamp - 1000,
      locked: false,
      version: 'score',
      edits: [edit({ id: 50 + i, after: String(team) })],
    })),
  };
}
export function missing(id = 10) {
  const g = converted(id);
  g.edits = [];
  for (const s of g.scores) s.edits = [];
  return g;
}
export const match = (...games: Game[]): Match => ({
  id: 2,
  osuId: 3,
  tournamentId: 4,
  status: VerificationStatus.Verified,
  tournamentStatus: VerificationStatus.Verified,
  lobbySize: 1,
  isLazer: false,
  decision: null,
  version: 'match',
  issue: null,
  games,
});
export function original(...games: Game[]): Source {
  return {
    digest: 'd'.repeat(64),
    games: new Map(
      games.map((g) => [
        g.osuId,
        {
          id: g.osuId,
          beatmap_id: g.beatmap,
          team_type: 'head-to-head',
          scores: g.scores.map((s) => ({
            user_id: s.osuPlayerId,
            match: { team: 'none' },
          })),
        },
      ])
    ),
  };
}
