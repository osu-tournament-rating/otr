import { Team, TeamType } from './enums';

interface Game {
  teamType: TeamType;
  scores: readonly { playerId: number; team: Team }[];
}

/**
 * Caller supplies only eligible games and scores. Resolve by player only
 * where colors cannot identify the two opponents. A native HeadToHead
 * game establishes opposition even when a TeamVs game has two blue scores.
 * Consistent TeamVs matches retain their usual colored rosters.
 */
export function resolveDuel(
  lobbySize: number,
  games: readonly Game[]
): readonly [number, number] | null {
  if (lobbySize !== 1 || !games.length) return null;
  const ids = new Set<number>();
  const red = new Set<number>();
  let headToHead = false;
  let invalidTeam = false;
  for (const game of games) {
    const [a, b] = game.scores;
    if (game.scores.length !== 2 || !a || !b || a.playerId === b.playerId)
      return null;
    ids.add(a.playerId);
    ids.add(b.playerId);
    if (ids.size !== 2) return null;
    if (game.teamType === TeamType.HeadToHead) headToHead = true;
    else if (game.teamType === TeamType.TeamVs) {
      if (a.team === Team.Red && b.team === Team.Blue) red.add(a.playerId);
      else if (b.team === Team.Red && a.team === Team.Blue) red.add(b.playerId);
      else invalidTeam = true;
    } else return null;
  }
  // In an already verified match, a separate map with the same two
  // players on opposite teams also establishes their identities.
  if (!headToHead && (red.size === 0 || (!invalidTeam && red.size === 1)))
    return null;
  const [first, second] = [...ids].sort((a, b) => a - b);
  return [first!, second!];
}
