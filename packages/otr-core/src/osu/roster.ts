import { resolveDuel } from './duel';
import {
  GameRejectionReason,
  Team,
  TeamType,
  VerificationStatus,
} from './enums';

/** Unordered sides of a fixed roster. Colors remain on individual scores. */
export type RosterSides = [number[], number[]];
export interface OpponentGame {
  teamType: TeamType;
  scores: readonly { playerId: number; score: number; team: Team }[];
}

type Candidate = {
  verificationStatus: VerificationStatus;
  rejectionReason: number;
  teamType: TeamType;
  scores: readonly {
    playerId: number;
    verificationStatus: VerificationStatus;
  }[];
};

const rosterReasons =
  GameRejectionReason.LobbySizeMismatch |
  GameRejectionReason.FailedTeamVsConversion |
  GameRejectionReason.InvalidTeamType;

/** Old imports can have InvalidTeamType from the former converter.
 * A pre-rejected game can supply a pair for review only when exactly
 * two scores independently passed their checks. */
export function rosterGames<G extends Candidate>(
  games: readonly G[],
  verifiedOnly = false
): G[] {
  const active = (status: VerificationStatus) =>
    status === VerificationStatus.Verified ||
    (!verifiedOnly && status === VerificationStatus.PreVerified);
  return games
    .filter(
      (g) =>
        (g.verificationStatus === VerificationStatus.Verified ||
          g.teamType === TeamType.HeadToHead ||
          g.teamType === TeamType.TeamVs) &&
        (active(g.verificationStatus) ||
          (!verifiedOnly &&
            g.verificationStatus === VerificationStatus.PreRejected &&
            g.rejectionReason !== 0 &&
            (g.rejectionReason & ~rosterReasons) === 0))
    )
    .map((g) => ({
      ...g,
      scores: g.scores.filter((s) => active(s.verificationStatus)),
    }))
    .filter((g) =>
      g.verificationStatus === VerificationStatus.PreRejected
        ? g.scores.length === 2
        : g.scores.length >= 2
    );
}

/** Give equivalent assignments one stable representation, including on retries. */
export function normalizeRosters([a, b]: RosterSides): RosterSides {
  const first = [...a].sort((x, y) => x - y);
  const second = [...b].sort((x, y) => x - y);
  return first[0]! < second[0]! ? [first, second] : [second, first];
}

/** Each map supplies one opposing pair. Only relationships within this
 * match imply teammates. Each disconnected group can still be flipped. */
export function rosterComponents(
  games: readonly Pick<OpponentGame, 'scores'>[]
): RosterSides[] | null {
  const edges = new Map<number, Set<number>>();
  for (const { scores } of games) {
    const [a, b] = scores;
    if (scores.length !== 2 || !a || !b || a.playerId === b.playerId)
      return null;
    for (const [p, q] of [
      [a.playerId, b.playerId],
      [b.playerId, a.playerId],
    ] as const) {
      if (!edges.has(p)) edges.set(p, new Set());
      edges.get(p)!.add(q);
    }
  }
  const sides = new Map<number, 0 | 1>();
  const groups: RosterSides[] = [];
  for (const id of [...edges.keys()].sort((a, b) => a - b)) {
    if (sides.has(id)) continue;
    const group: RosterSides = [[], []];
    const stack = [id];
    sides.set(id, 0);
    while (stack.length) {
      const p = stack.pop()!;
      const side = sides.get(p)!;
      group[side].push(p);
      for (const opponent of edges.get(p)!) {
        if (sides.get(opponent) === side) return null;
        if (sides.has(opponent)) continue;
        sides.set(opponent, side === 0 ? 1 : 0);
        stack.push(opponent);
      }
    }
    groups.push(normalizeRosters(group));
  }
  return groups;
}

/** Move a player to the other side of a match, along with everyone whose side
 * follows from facing them. Null when that leaves the same split: sides are
 * unordered, so a match whose players are all connected has only one. */
export function swapRosterSide(
  games: readonly OpponentGame[],
  sides: RosterSides,
  playerId: number
): { sides: RosterSides; moved: number[] } | null {
  const groups = rosterComponents(games);
  const group = groups?.find((g) => g.flat().includes(playerId));
  if (!groups || !group || groups.length < 2 || !validRosters(games, sides))
    return null;
  const moving = new Set(group.flat());
  const swap = (from: number[], to: number[]) => [
    ...from.filter((p) => !moving.has(p)),
    ...to.filter((p) => moving.has(p)),
  ];
  return {
    sides: normalizeRosters([
      swap(sides[0], sides[1]),
      swap(sides[1], sides[0]),
    ]),
    moved: [...moving],
  };
}

export function validRosters(
  games: readonly OpponentGame[],
  sides: RosterSides
): boolean {
  if (!games.length || !sides[0].length || !sides[1].length) return false;
  const first = new Set(sides[0]);
  const all = new Set(sides.flat());
  if (all.size !== sides[0].length + sides[1].length) return false;
  const active = new Set<number>();
  for (const { teamType, scores } of games) {
    if (teamType !== TeamType.HeadToHead && teamType !== TeamType.TeamVs)
      return false;
    if (scores.length !== 2) return false;
    const [a, b] = scores;
    if (!a || !b || first.has(a.playerId) === first.has(b.playerId))
      return false;
    if (!all.has(a.playerId) || !all.has(b.playerId)) return false;
    active.add(a.playerId);
    active.add(b.playerId);
  }
  return all.size === active.size;
}

export function scoreRosters(
  games: readonly OpponentGame[],
  sides: RosterSides
) {
  if (!validRosters(games, sides)) return null;
  const roster = new Set(sides[0]);
  let first = 0,
    second = 0,
    ties = 0;
  for (const { scores } of games) {
    const a = scores[0]!,
      b = scores[1]!;
    if (a.score === b.score) ties++;
    else if (roster.has(a.score > b.score ? a.playerId : b.playerId)) first++;
    else second++;
  }
  return { first, second, ties };
}

/** Explicit decisions never apply to a larger lobby or an altered lineup. */
export function confirmedRosters(
  lobbySize: number,
  games: readonly OpponentGame[],
  sides?: RosterSides | null
) {
  return lobbySize === 1 && sides && validRosters(games, sides) ? sides : null;
}

/** Teams stay fixed throughout a tournament. A chain of confirmed teammates
 * must never join two sides of a recorded match. */
export function compatibleRosters(
  decisions: readonly RosterSides[],
  maximum?: number | null
) {
  const leader = new Map<number, number>();
  function root(p: number) {
    let r = p;
    while (leader.has(r)) r = leader.get(r)!;
    while (leader.has(p)) {
      const old = leader.get(p)!;
      leader.set(p, r);
      p = old;
    }
    return r;
  }
  for (const sides of decisions) {
    for (const side of sides) {
      if (!side.length) return false;
      for (const id of side) {
        const a = root(id),
          b = root(side[0]!);
        if (a !== b) leader.set(a, b);
      }
    }
  }
  if (maximum != null) {
    const sizes = new Map<number, number>();
    for (const p of new Set(decisions.flat(2))) {
      const team = root(p),
        n = (sizes.get(team) ?? 0) + 1;
      if (n > maximum) return false;
      sizes.set(team, n);
    }
  }
  return decisions.every(([a, b]) => root(a[0]!) !== root(b[0]!));
}

/** Validate a complete 1v1 series before replacing any stored results.
 * When colors identify each side throughout the match, retain them. */
export function seriesRosters(
  games: readonly OpponentGame[],
  decision?: RosterSides | null
): { native: boolean; sides: RosterSides } | null {
  if (decision)
    return validRosters(games, decision)
      ? { native: false, sides: decision }
      : null;
  const pair = resolveDuel(1, games);
  if (pair) return { native: false, sides: [[pair[0]], [pair[1]]] };
  const red = new Set<number>(),
    blue = new Set<number>();
  for (const g of games) {
    if (g.teamType === TeamType.HeadToHead || g.scores.length !== 2)
      return null;
    const r = g.scores.find((s) => s.team === Team.Red),
      b = g.scores.find((s) => s.team === Team.Blue);
    if (!r || !b) return null;
    red.add(r.playerId);
    blue.add(b.playerId);
  }
  if (!red.size || [...red].some((p) => blue.has(p))) return null;
  return { native: true, sides: [[...red], [...blue]] };
}
