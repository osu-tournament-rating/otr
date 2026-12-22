import { Team, TeamType } from './enums';
import {
  normalizeRosters,
  rosterComponents,
  seriesRosters,
  type OpponentGame,
  type RosterSides,
} from './roster';
import { join, proveSplits, type Choice, type Flip } from './roster-search';

export interface SeriesEvidence {
  id: number;
  games: readonly OpponentGame[];
  decision?: RosterSides | null;
}
export type RosterStatus =
  | 'confirmed'
  | 'native'
  | 'duel'
  | 'match'
  | 'tournament'
  | 'unconfirmed'
  | 'ambiguous'
  | 'invalid'
  | 'conflict'
  | 'limit';
export type InferredSeries = {
  status: RosterStatus;
  native: boolean;
  sides: RosterSides | null;
  /** Fixed orientations relative to the lowest player ID, for the editor. */
  orientations?: (Flip | null)[];
};
export type TournamentRosters = {
  matches: Map<number, InferredSeries>;
  /** Only players who appeared. Singletons have no proven teammates. */
  groups: number[][];
};

type Evidence = {
  id: number;
  groups: RosterSides[];
  choices: Choice[];
  direct: ReturnType<typeof seriesRosters>;
  decision: boolean;
  anchor: RosterSides | null;
};
const sorted = (ids: Iterable<number>) => Array.from(ids).sort((a, b) => a - b);
const hold = (status: RosterStatus): InferredSeries => ({
  status,
  native: false,
  sides: null,
});

function materialize(
  groups: RosterSides[],
  orientations: (Flip | null)[]
): RosterSides | null {
  if (orientations.includes(null)) return null;
  const sides: RosterSides = [[], []];
  for (const [i, group] of groups.entries()) {
    const side = orientations[i]!;
    sides[side].push(...group[0]);
    sides[side === 0 ? 1 : 0].push(...group[1]);
  }
  return normalizeRosters(sides);
}

/** Only eligible pairs enter this function. A shared opponent implies a
 * teammate inside a match, never across separate matches. The caller must
 * supply a documented roster limit or leave it unknown. */
export function inferTournament(
  input: readonly SeriesEvidence[],
  maximum?: number | null
): TournamentRosters {
  const cap = maximum ?? Infinity;
  if (maximum != null && (!Number.isSafeInteger(maximum) || maximum < 1))
    throw new Error('Invalid maximum roster size');
  const matches = new Map<number, InferredSeries>();
  const opponents = new Map<number, Set<number>>();
  const fixed = new Map<number, Set<number>>();
  const evidence: Evidence[] = [];
  const connect = (side: number[]) => {
    for (const id of side) join(fixed, side[0]!, id);
  };
  for (const m of [...input].sort((a, b) => a.id - b.id)) {
    const parts = rosterComponents(m.games);
    if (!parts?.length) {
      matches.set(m.id, hold('invalid'));
      continue;
    }
    const direct = seriesRosters(m.games, m.decision);
    if (m.decision && !direct) {
      matches.set(m.id, hold('conflict'));
      continue;
    }
    if (
      m.games.some(
        (g) =>
          g.teamType !== TeamType.HeadToHead && g.teamType !== TeamType.TeamVs
      )
    ) {
      matches.set(m.id, hold('invalid'));
      continue;
    }
    const colored = m.games.filter(
      (g) =>
        g.teamType === TeamType.TeamVs &&
        g.scores.some((s) => s.team === Team.Red) &&
        g.scores.some((s) => s.team === Team.Blue)
    );
    if (
      !direct &&
      !colored.length &&
      !m.games.some((g) => g.teamType === TeamType.HeadToHead)
    ) {
      matches.set(m.id, hold('unconfirmed'));
      continue;
    }
    for (const { scores } of m.games) {
      const a = scores[0]!.playerId,
        b = scores[1]!.playerId;
      for (const [p, q] of [
        [a, b],
        [b, a],
      ] as const) {
        if (!opponents.has(p)) {
          opponents.set(p, new Set());
          fixed.set(p, new Set([p]));
        }
        opponents.get(p)!.add(q);
      }
    }
    const groups =
      direct && (!direct.native || parts.length === 1) ? [direct.sides] : parts;
    for (const group of groups) for (const side of group) connect(side);
    // A stable set of native colors can orient disconnected pairs in a
    // mixed lobby. If players swapped colors rely on actual opponents.
    const anchor =
      !m.decision && groups.length > 1 && colored.length
        ? seriesRosters(colored)
        : null;
    const [[a], [b]] = groups[0]!;
    const choices = groups
      .slice(1)
      .map(([[c], [d]]): Choice => [a!, b!, c!, d!]);
    evidence.push({
      id: m.id,
      groups,
      choices,
      direct,
      decision: !!m.decision,
      anchor: anchor?.native ? anchor.sides : null,
    });
  }
  // A color can change when both teams substitute at once. Check colors
  // against the forced opponent relationships first. Check each independently
  // so the order of the lobbies cannot break a tie.
  const trusted = evidence.filter((m) => {
    if (!m.anchor) return false;
    const [left, right] = m.anchor.map(
      (ids) => new Set(ids.flatMap((p) => [...fixed.get(p)!]))
    );
    const valid = (side: Set<number>) =>
      side.size <= cap &&
      ![...side].some((p) => [...opponents.get(p)!].some((q) => side.has(q)));
    return (
      valid(left!) && valid(right!) && ![...left!].some((p) => right!.has(p))
    );
  });
  for (const m of trusted) {
    for (const side of m.anchor!) connect(side);
    if (m.direct) {
      m.groups = [m.direct.sides];
      m.choices = [];
    }
  }
  const invalid = new Set<number>();
  for (const group of new Set(fixed.values())) {
    if (
      group.size > cap ||
      [...group].some((id) => [...opponents.get(id)!].some((p) => group.has(p)))
    )
      for (const id of group) invalid.add(id);
  }
  // Only possible teammate joins create dependencies between choices.
  // An unrelated match should never lose its result to another conflict.
  const scope = new Map(fixed);
  for (const { choices } of evidence)
    for (const choice of choices)
      for (const id of choice) join(scope, choice[0], id);
  const regions = Map.groupBy(
    evidence.filter((m) => m.choices.length),
    (m) => scope.get(m.choices[0]![0])!
  );
  const certain = new Map(fixed);
  const budget = { remaining: 100000 };
  for (const [members, series] of regions) {
    const initial = new Map([...members].map((p) => [p, fixed.get(p)!]));
    const proof = [...members].some((p) => invalid.has(p))
      ? 'conflict'
      : proveSplits(
          initial,
          opponents,
          series.flatMap((m) => m.choices),
          cap,
          budget
        );
    if (typeof proof === 'string') {
      for (const m of series) matches.set(m.id, hold(proof));
      continue;
    }
    for (const [p, side] of proof.known) certain.set(p, side);
    for (const m of series) {
      const orientations = [
        0 as const,
        ...m.choices.map((c) => proof.fixed.get(c) ?? null),
      ];
      const sides = materialize(m.groups, orientations);
      matches.set(m.id, {
        sides,
        native: false,
        status: sides ? 'tournament' : 'ambiguous',
        orientations,
      });
    }
  }
  for (const m of evidence) {
    if (m.choices.length) continue;
    const sides = m.groups[0]!;
    if (
      sides.some(
        (side) => side.length > 1 && side.some((id) => invalid.has(id))
      )
    ) {
      matches.set(m.id, hold('conflict'));
      continue;
    }
    matches.set(m.id, {
      sides,
      native: m.direct?.native ?? false,
      status: m.decision
        ? 'confirmed'
        : m.direct?.native
          ? 'native'
          : m.direct
            ? 'duel'
            : 'match',
    });
  }
  for (const id of invalid) certain.set(id, new Set([id]));
  const groups = [...new Set(certain.values())]
    .map(sorted)
    .sort((a, b) => a[0]! - b[0]!);
  return { matches, groups };
}
