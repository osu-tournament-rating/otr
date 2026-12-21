import type { RosterSides } from '@otr/core/osu/roster';
import type { Team, TeamType, VerificationStatus } from '@otr/core/osu';

/** An existing mode or score audit. Times are microseconds since the epoch.
 * Converting PostgreSQL timestamps to JS Date would lose the legacy offset. */
export type Edit = {
  id: number;
  at: number;
  event: string | null;
  attributed: boolean;
  before: string | null;
  after: string | null;
  created: boolean;
  movedFrom: string | null;
  movedTo: string | null;
  identityChange: boolean;
  fetched?: boolean;
  converted?: boolean;
  nativeRollback?: boolean;
  releasedSourceId?: number | null;
};
export type Score = {
  id: number;
  playerId: number;
  osuPlayerId: number;
  team: Team;
  status: VerificationStatus;
  updated: string;
  created: number | null;
  locked: boolean;
  sourceId?: number | null;
  version: string;
  edits: Edit[];
};
export type Game = {
  id: number;
  osuId: number;
  beatmap: number | null;
  mode: TeamType;
  status: VerificationStatus;
  updated: string;
  version: string;
  locked: boolean;
  sourceId?: number | null;
  edits: Edit[];
  scores: Score[];
};
export type Match = {
  id: number;
  osuId: number;
  tournamentId: number;
  status: VerificationStatus;
  tournamentStatus: VerificationStatus;
  lobbySize: number;
  isLazer: boolean;
  decision: RosterSides | null;
  version: string;
  issue: string | null;
  games: Game[];
};
export type Original = {
  id: number;
  beatmap_id: number | null;
  team_type: string;
  scores: { user_id: number; match?: { team?: string | null } | null }[];
};
export type Source = { digest: string; games: Map<number, Original> };
export type Evidence =
  | 'event'
  | 'timestamp'
  | 'legacy-offset'
  | 'legacy-link'
  | 'merged-play'
  | 'cache'
  | 'cache-subset'
  | 'cache-peers';
export interface Change {
  game: number;
  osuGame: number;
  modeAudit: number | null;
  evidence: Evidence;
  supportingGames: number[];
  scores: {
    score: number;
    player: number;
    osuPlayer: number;
    team: Team;
    teamAudit: number | null;
  }[];
}
export type Hold =
  | 'native'
  | 'fetch'
  | 'admin'
  | 'protected'
  | 'changed'
  | 'missing'
  | 'unsupported'
  | 'identity'
  | 'conflicting-audit'
  | 'invalid-sides';
export type Outcome = Change | Hold;
export type Entry = {
  match: number;
  osuMatch: number;
  tournament: number;
  before: string;
  source: string | null;
  changes: Change[];
  held: { game: number; reason: Hold }[];
  rosterIssue: boolean;
};
