import { createHash } from 'node:crypto';
import { Team, TeamType, VerificationStatus } from '@otr/core/osu';
import { resolveDuel } from '@otr/core/osu/duel';
import { confirmedRosters } from '@otr/core/osu/roster';
import type {
  Change,
  Edit,
  Entry,
  Evidence,
  Game,
  Match,
  Original,
  Outcome,
  Score,
  Source,
} from './types';

export const digest = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');
const changed = (e: Edit) => !e.created && e.before !== e.after;
const moved = (e: Edit) => !e.created && e.movedFrom !== e.movedTo;
const assigned = (s: Score) => s.team === Team.Red || s.team === Team.Blue;
const neutral = (g: Original) =>
  g.team_type === 'head-to-head' &&
  g.scores.every((s) => s.match?.team === 'none');
const players = (g: Original) => new Set(g.scores.map((s) => s.user_id));
function eligibleSides(g: Game) {
  const colored = g.scores.filter(assigned);
  return (
    colored.length >= 1 &&
    colored.length <= 2 &&
    new Set(colored.map((s) => s.team)).size === colored.length &&
    new Set(g.scores.map((s) => s.osuPlayerId)).size === g.scores.length &&
    g.scores.every(
      (s) =>
        assigned(s) ||
        (s.team === Team.NoTeam &&
          [
            VerificationStatus.Rejected,
            VerificationStatus.PreRejected,
          ].includes(s.status))
    )
  );
}

/** Corroboration for a missing beatmap ID uses only direct, positive
 * beatmap matches in this exact lobby, with identical retained sides. */
function corroboration(game: Game, match: Match, source: Source) {
  const sides = game.scores.filter(assigned);
  return match.games
    .filter((g) => {
      const raw = source.games.get(g.osuId);
      if (
        !raw ||
        !g.beatmap ||
        raw.beatmap_id !== g.beatmap ||
        !neutral(raw) ||
        g.mode !== TeamType.TeamVs ||
        !eligibleSides(g)
      )
        return false;
      const known = players(raw);
      return (
        g.scores.every((s) => known.has(s.osuPlayerId)) &&
        g.scores.filter(assigned).length === sides.length &&
        sides.every((s) =>
          g.scores.some(
            (o) => o.osuPlayerId === s.osuPlayerId && o.team === s.team
          )
        )
      );
    })
    .map((g) => g.osuId);
}

function link(game: Edit, score: Score, corroborated: boolean) {
  // Check the whole tail, including edits after a matching update. A
  // different transaction cannot inherit an older score's evidence.
  const tail = score.edits.filter((e) => changed(e) && e.at >= game.at);
  const edit = tail[0];
  if (
    tail.length !== 1 ||
    !edit ||
    edit.attributed ||
    edit.before !== '0' ||
    edit.after !== String(score.team) ||
    edit.event !== game.event
  )
    return null;
  if (edit.at === game.at) return edit;
  // The retired per-entity clock was in use for this interval only.
  if (
    game.event !== null ||
    game.at < Date.UTC(2025, 5, 1) * 1000 ||
    game.at >= Date.UTC(2025, 8, 1) * 1000 ||
    edit.at - game.at >= 50000 ||
    (score.created === null ? !corroborated : score.created > game.at)
  )
    return null;
  return edit;
}

function classify(
  game: Game,
  match: Match,
  source: Source | undefined,
  unchanged?: (m: Match, g: Game) => boolean
): Outcome {
  if (match.lobbySize !== 1 || game.mode !== TeamType.TeamVs)
    return 'unsupported';
  if (
    game.locked ||
    game.sourceId === -1 ||
    game.scores.some((s) => s.locked || s.sourceId === -1)
  )
    return 'protected';
  const mode = game.edits.findLast(changed);
  // A refetch can write the very same values in one transaction. Reject
  // those events and compensations, even if a match has since been merged.
  if (mode?.fetched) return 'fetch';
  if (mode?.nativeRollback) return 'protected';
  // Untagged conversion evidence ends at the retirement of the writer in
  // #1311. The preceding release tagged conversions explicitly.
  if (
    mode &&
    mode.at >= Date.UTC(2026, 11, 21, 6, 34, 51) * 1000 &&
    !mode.converted
  )
    return 'unsupported';
  // A conversion can immediately follow an admin switching a genuine
  // TeamVs game to HeadToHead. Creation and human reversals take priority.
  if (
    game.edits.some((e) => e.created && e.after === '2') ||
    game.scores.some((s) =>
      s.edits.some((e) => e.created && ['1', '2'].includes(e.after ?? ''))
    )
  )
    return 'native';
  if (
    mode?.attributed ||
    game.edits.some((e) => changed(e) && e.attributed && e.after === '0')
  )
    return 'admin';
  if (mode && (mode.before !== '0' || mode.after !== '2'))
    return 'conflicting-audit';
  const creation = game.edits.find((e) => e.created);
  if (!mode && creation) return 'conflicting-audit';
  if (!mode && match.isLazer) return 'unsupported';
  const raw = match.isLazer ? undefined : source?.games.get(game.osuId);
  if (raw?.team_type === 'team-vs')
    return mode ? 'conflicting-audit' : 'native';
  if (!mode && !raw) return 'missing';
  if (!mode && unchanged && !unchanged(match, game)) return 'changed';
  if (!eligibleSides(game)) return 'invalid-sides';
  if (
    game.edits.some((e) => e.identityChange) ||
    game.scores.some((s) => s.edits.some((e) => e.identityChange))
  )
    return 'identity';
  const moves = game.scores.flatMap((s) =>
    s.edits
      .filter(
        (e) =>
          moved(e) &&
          !(
            mode &&
            e.movedFrom === '0' &&
            e.movedTo === String(game.id) &&
            e.at < mode.at
          )
      )
      .map((edit) => ({ s, edit }))
  );
  if (moves.some(({ edit }) => edit.movedTo !== String(game.id)))
    return 'identity';
  const merged = moves.filter(({ edit }) => edit.movedFrom !== '0');
  const links = new Map<number, Edit>();
  if (mode) {
    for (const score of game.scores) {
      if (!assigned(score)) {
        if (score.edits.some(changed)) return 'conflicting-audit';
        continue;
      }
      const prior = score.edits.some(
        (e) =>
          e.at < mode.at && e.movedFrom === '0' && e.movedTo === String(game.id)
      );
      // An old -infinity timestamp is not evidence. Only a prior link or
      // an independently matched, unassigned play can fill that gap.
      const corroborated =
        prior ||
        !!(
          moves.length &&
          raw &&
          neutral(raw) &&
          players(raw).has(score.osuPlayerId)
        );
      const pair = link(mode, score, corroborated);
      if (!pair)
        return score.edits.some((e) => changed(e) && e.attributed)
          ? 'admin'
          : 'conflicting-audit';
      if (mode.converted && !pair.converted) return 'conflicting-audit';
      links.set(score.id, pair);
    }
  } else if (
    game.edits.some(moved) ||
    game.scores.some((s) => s.edits.some(changed))
  )
    return 'conflicting-audit';

  const supportingGames: number[] = [];
  let evidence: Evidence;
  if (raw && (!neutral(raw) || raw.id !== game.osuId)) return 'identity';
  if (mode && !moves.length) {
    if (
      raw &&
      (raw.beatmap_id !== game.beatmap ||
        game.scores.some((s) => !players(raw).has(s.osuPlayerId)))
    )
      return 'identity';
    evidence =
      mode.event !== null
        ? 'event'
        : [...links.values()].some((s) => s.at !== mode.at)
          ? 'legacy-offset'
          : 'timestamp';
  } else {
    if (!source || !raw || !neutral(raw)) return 'missing';
    const known = players(raw);
    if (known.size !== raw.scores.length) return 'identity';
    if (merged.length) {
      // A split play has one explicit score move. Require a single other
      // neutral play of the same map containing that missing player.
      const movedScore = merged[0]!.s;
      if (
        !mode ||
        moves.length !== 1 ||
        !merged[0]!.edit.attributed ||
        !game.beatmap ||
        game.beatmap !== raw.beatmap_id ||
        known.has(movedScore.osuPlayerId) ||
        game.scores.some((s) => s !== movedScore && !known.has(s.osuPlayerId))
      )
        return 'identity';
      const plays = [...source.games.values()].filter(
        (g) =>
          g.id !== raw.id &&
          g.beatmap_id === raw.beatmap_id &&
          players(g).has(movedScore.osuPlayerId)
      );
      if (
        plays.length !== 1 ||
        !neutral(plays[0]!) ||
        match.games.some((g) => g.osuId === plays[0]!.id)
      )
        return 'identity';
      supportingGames.push(plays[0]!.id);
      evidence = 'merged-play';
    } else {
      if (game.scores.some((s) => !known.has(s.osuPlayerId))) return 'identity';
      if (!game.beatmap && !raw.beatmap_id) {
        supportingGames.push(...corroboration(game, match, source));
        if (supportingGames.length < 3) return 'identity';
        evidence = 'cache-peers';
      } else if (!game.beatmap || game.beatmap !== raw.beatmap_id)
        return 'identity';
      else
        evidence = moves.length
          ? 'legacy-link'
          : known.size > game.scores.length
            ? 'cache-subset'
            : 'cache';
    }
  }
  return {
    game: game.id,
    osuGame: game.osuId,
    modeAudit: mode?.id ?? null,
    evidence,
    supportingGames,
    scores: game.scores.filter(assigned).map((s) => ({
      score: s.id,
      player: s.playerId,
      osuPlayer: s.osuPlayerId,
      team: s.team,
      teamAudit: links.get(s.id)?.id ?? null,
    })),
  };
}

export function needsRoster(m: Match, changes: Change[]) {
  if (
    m.status !== VerificationStatus.Verified ||
    m.tournamentStatus !== VerificationStatus.Verified
  )
    return false;
  const restored = new Set(changes.map((c) => c.game));
  const games = m.games
    .filter((g) => g.status === VerificationStatus.Verified)
    .map((g) => ({
      teamType: restored.has(g.id) ? TeamType.HeadToHead : g.mode,
      scores: g.scores
        .filter((s) => s.status === VerificationStatus.Verified)
        .map((s) => ({
          playerId: s.playerId,
          score: 0,
          team: restored.has(g.id) ? Team.NoTeam : s.team,
        })),
    }))
    .filter((g) => g.scores.length >= 2);
  return (
    games.some((g) => g.teamType === TeamType.HeadToHead) &&
    !(m.decision
      ? confirmedRosters(m.lobbySize, games, m.decision)
      : resolveDuel(m.lobbySize, games))
  );
}

export function compare(
  match: Match,
  source?: Source,
  unchanged?: (m: Match, g: Game) => boolean
): Entry {
  const changes: Change[] = [];
  const held: Entry['held'] = [];
  for (const g of match.games) {
    if (g.mode !== TeamType.TeamVs) continue;
    const outcome = classify(g, match, source, unchanged);
    if (typeof outcome === 'string') held.push({ game: g.id, reason: outcome });
    else changes.push(outcome);
  }
  return {
    match: match.id,
    osuMatch: match.osuId,
    tournament: match.tournamentId,
    before: digest(JSON.stringify(match)),
    source: source?.digest ?? null,
    changes,
    held,
    rosterIssue: changes.length > 0 && needsRoster(match, changes),
  };
}
