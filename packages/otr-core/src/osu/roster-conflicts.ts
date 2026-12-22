import {
  normalizeRosters,
  type OpponentGame,
  type RosterSides,
} from './roster';

type Game = Pick<OpponentGame, 'scores'> & { id: number };

export type RosterConflicts = {
  /** Players whose relative teams are the same in every closest split. Both
   * sides are empty when the games support no split over another. */
  sides: RosterSides;
  /** Every game that breaks at least one closest split. Games without
   * exactly two players are always included. */
  gameIds: number[];
  /** How many of those games are wrong at the least. Fewer than
   * `gameIds.length` when the games cannot tell which ones they are. */
  minimum: number;
};

/** Every split is tried, so the work doubles with each player. */
const MAX_PLAYERS = 16;

/**
 * Finds the fixed teams that the most games agree with, for a match where no
 * split fits them all. It only points an admin at the games to check: it
 * never proves a roster. Returns null when there are too many players to try
 * every split.
 */
export function findRosterConflicts(
  games: readonly Game[]
): RosterConflicts | null {
  const invalid = new Set<number>();
  const pairs = new Map<string, { a: number; b: number; ids: number[] }>();
  const index = new Map<number, number>();
  const indexOf = (id: number) => {
    if (!index.has(id)) index.set(id, index.size);
    return index.get(id)!;
  };
  for (const { id, scores } of games) {
    const [first, second] = scores;
    if (
      scores.length !== 2 ||
      !first ||
      !second ||
      first.playerId === second.playerId
    ) {
      invalid.add(id);
      continue;
    }
    const a = indexOf(first.playerId);
    const b = indexOf(second.playerId);
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const pair = pairs.get(key);
    if (pair) pair.ids.push(id);
    else pairs.set(key, { a, b, ids: [id] });
  }
  const players = [...index.keys()];
  if (players.length > MAX_PLAYERS) return null;

  const edges = [...pairs.values()];
  const all = 2 ** players.length - 1;
  let fewest = Infinity;
  let broken = new Set<(typeof edges)[number]>();
  // Per player, the others who are always, or ever, on the same team.
  let always: number[] = [];
  let ever: number[] = [];
  // The first player stays on one side, because swapping sides changes nothing.
  for (let split = 0; split <= all; split += 2) {
    const wrong = edges.filter(
      ({ a, b }) => ((split >> a) & 1) === ((split >> b) & 1)
    );
    const count = wrong.reduce((sum, { ids }) => sum + ids.length, 0);
    if (count > fewest) continue;
    if (count < fewest) {
      fewest = count;
      broken = new Set();
      always = players.map(() => all);
      ever = players.map(() => 0);
    }
    for (const edge of wrong) broken.add(edge);
    players.forEach((_, i) => {
      const teammates = (split >> i) & 1 ? split : all ^ split;
      always[i]! &= teammates;
      ever[i]! |= teammates;
    });
  }

  // Players in unrelated games, or whose games disagree evenly, have no known
  // relation. Show the group that explains the most conflicts, then the largest.
  let best: { sides: RosterSides; conflicts: number } | null = null;
  for (let i = 0; i < players.length; i++) {
    const sides: RosterSides = [
      players.filter((_, j) => (always[i]! >> j) & 1),
      players.filter((_, j) => !((ever[i]! >> j) & 1)),
    ];
    if (!sides[1].length) continue;
    const placed = new Set(sides.flat());
    const conflicts = [...broken].filter(
      ({ a, b }) => placed.has(players[a]!) && placed.has(players[b]!)
    ).length;
    if (
      !best ||
      conflicts > best.conflicts ||
      (conflicts === best.conflicts && placed.size > best.sides.flat().length)
    )
      best = { sides, conflicts };
  }

  const conflicting = new Set([
    ...invalid,
    ...[...broken].flatMap(({ ids }) => ids),
  ]);
  return {
    sides: best ? normalizeRosters(best.sides) : [[], []],
    gameIds: games.filter((g) => conflicting.has(g.id)).map((g) => g.id),
    minimum: invalid.size + (edges.length ? fewest : 0),
  };
}
