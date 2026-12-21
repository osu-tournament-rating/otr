/** The two orientations of a disconnected group relative to its match's
 * first group. Each pair of representatives is already known to oppose. */
export type Choice = readonly [number, number, number, number];
export type Flip = 0 | 1;
type Groups = Map<number, Set<number>>;
type Pair = readonly [number, number];
type Witness = { picks: Map<Choice, Flip>; groups: Groups };

/** Sets are immutable once shared across branches. */
export function join(groups: Groups, a: number, b: number) {
  const first = groups.get(a)!,
    second = groups.get(b)!;
  if (first === second) return;
  const combined = new Set([...first, ...second]);
  for (const id of combined) groups.set(id, combined);
}
function orient(groups: Groups, [a, b, c, d]: Choice, flip: Flip) {
  join(groups, a, flip ? d : c);
  join(groups, b, flip ? c : d);
}

function compatible(
  groups: Groups,
  a: number,
  b: number,
  opponents: Groups,
  cap: number,
  ban?: Pair
) {
  const first = groups.get(a)!,
    second = groups.get(b)!;
  if (first === second) return true;
  if (first.size + second.size > cap) return false;
  if (
    ban &&
    ((first.has(ban[0]) && second.has(ban[1])) ||
      (first.has(ban[1]) && second.has(ban[0])))
  )
    return false;
  for (const p of first)
    for (const q of opponents.get(p)!) if (second.has(q)) return false;
  return true;
}

const exhausted = Symbol('search limit');

/** Find one complete solution, then try to disprove each assignment. A
 * single alternate solution can establish ambiguity for several matches. */
export function proveSplits(
  initial: Groups,
  opponents: Groups,
  choices: Choice[],
  cap: number,
  budget: { remaining: number }
) {
  // Bound both search depth and total work. A limit is never a unique answer.
  if (choices.length > 128) return 'limit';
  function search(pin?: [Choice, Flip], ban?: Pair): Witness | null {
    function attempt(
      groups: Groups,
      pending: Choice[],
      picks: Map<Choice, Flip>
    ): Witness | null {
      while (pending.length) {
        let forced: [Choice, Flip] | undefined;
        for (const choice of pending) {
          if (--budget.remaining < 0) throw exhausted;
          const [a, b, c, d] = choice;
          const fits = (p: number, q: number) =>
            compatible(groups, p, q, opponents, cap, ban);
          const straight =
            (!pin || pin[0] !== choice || pin[1] === 0) &&
            fits(a, c) &&
            fits(b, d);
          const swapped =
            (!pin || pin[0] !== choice || pin[1] === 1) &&
            fits(a, d) &&
            fits(b, c);
          if (!straight && !swapped) return null;
          if (straight !== swapped) {
            forced = [choice, straight ? 0 : 1];
            break;
          }
        }
        if (forced) {
          const [choice, flip] = forced;
          orient(groups, choice, flip);
          picks.set(choice, flip);
          pending = pending.filter((x) => x !== choice);
          continue;
        }
        const choice = pending[0]!;
        for (const flip of [0, 1] as const) {
          const next = new Map(groups);
          orient(next, choice, flip);
          const result = attempt(
            next,
            pending.slice(1),
            new Map(picks).set(choice, flip)
          );
          if (result) return result;
        }
        return null;
      }
      return { groups, picks };
    }
    return attempt(new Map(initial), choices, new Map());
  }

  try {
    const first = search();
    if (!first) return 'conflict';
    const fixed = new Map(first.picks);
    // An intersection of sampled solutions alone is insufficient. Test any
    // remaining possible teammate link with an extra opposition constraint.
    const possible = new Map(first.groups);
    function consider(other: Witness) {
      for (const [key, flip] of fixed)
        if (other.picks.get(key) !== flip) fixed.delete(key);
      for (const group of new Set(possible.values())) {
        const subsets = Map.groupBy(group, (id) => other.groups.get(id)!);
        for (const subset of subsets.values()) {
          const members = new Set(subset);
          for (const id of members) possible.set(id, members);
        }
      }
    }
    for (const [choice, flip] of fixed) {
      const alternate = search([choice, flip === 0 ? 1 : 0]);
      if (alternate) consider(alternate);
    }
    const known = new Map(initial);
    for (const [choice, flip] of fixed) orient(known, choice, flip);
    for (const group of new Set(possible.values())) {
      for (const a of group)
        for (const b of group) {
          if (
            a >= b ||
            known.get(a) === known.get(b) ||
            possible.get(a) !== possible.get(b)
          )
            continue;
          const separate = search(undefined, [a, b]);
          if (separate) consider(separate);
          else join(known, a, b);
        }
    }
    return { fixed, known };
  } catch (error) {
    if (error === exhausted) return 'limit';
    throw error;
  }
}
