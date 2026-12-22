import type { PoolClient } from 'pg';
import type { nativeModeRestorations } from '@otr/core/db/schema';
import { Team, TeamType } from '@otr/core/osu';
import { digest } from './evidence';
import { approvedManifest, batchSize, propose } from './manifest';
import { lockMatches, readMatches } from './reader';
import type { SourceCache } from './source-cache';
import type { Entry, Match, Edit } from './types';

type Journal = typeof nativeModeRestorations.$inferSelect;
type Progress = {
  matches: number;
  games: number;
  scores: number;
  skipped: number;
  stale: number[];
  batches: number;
};
function requireSame(ok: boolean, what: string) {
  if (!ok) throw new Error('Unexpected ' + what + ' during restoration');
}

function audit(
  previous: Edit[],
  current: Edit[],
  event: string,
  from: number,
  to: number
) {
  const found = current.filter((e) => e.event === event);
  const row = found[0];
  if (
    current.length !== previous.length + 1 ||
    found.length !== 1 ||
    !row ||
    row.created ||
    row.attributed ||
    row.before !== String(from) ||
    row.after !== String(to) ||
    row.identityChange ||
    row.movedFrom !== row.movedTo
  )
    throw new Error('Missing or conflicting audit for event ' + event);
  return row.id;
}

/** Check the post-image and keep exact audit IDs. Hashes include every
 * column except the one mode or team value checked independently. */
function verify(
  before: Match,
  after: Match,
  entry: Entry,
  event: string,
  undo: boolean
) {
  requireSame(
    before.version === after.version &&
      before.games.length === after.games.length,
    'match change'
  );
  const proofs: Journal['audits'] = [];
  for (const [i, g] of before.games.entries()) {
    const current = after.games[i]!;
    const change = entry.changes.find((c) => c.game === g.id);
    if (!change) {
      requireSame(
        JSON.stringify(g) === JSON.stringify(current),
        'unplanned game change'
      );
      continue;
    }
    requireSame(
      g.id === current.id &&
        g.scores.length === current.scores.length &&
        g.version.split(':')[1] === current.version.split(':')[1] &&
        current.mode === (undo ? TeamType.TeamVs : TeamType.HeadToHead) &&
        !current.locked,
      'game change'
    );
    requireSame(
      undo
        ? current.sourceId === (g.edits.at(-1)?.releasedSourceId ?? null)
        : current.sourceId == null &&
            (current.edits.find((e) => e.event === event)?.releasedSourceId ??
              null) === (g.sourceId ?? null),
      'mode source'
    );
    const mode = audit(g.edits, current.edits, event, g.mode, current.mode);
    const scores: number[] = [];
    for (const [j, s] of g.scores.entries()) {
      const now = current.scores[j]!;
      const planned = change.scores.find((c) => c.score === s.id);
      if (!planned) {
        requireSame(
          JSON.stringify(s) === JSON.stringify(now),
          'unplanned score change'
        );
        continue;
      }
      requireSame(
        s.id === now.id &&
          s.version.split(':')[1] === now.version.split(':')[1] &&
          !now.locked &&
          now.team === (undo ? planned.team : Team.NoTeam),
        'score change'
      );
      requireSame(
        undo
          ? now.sourceId === (s.edits.at(-1)?.releasedSourceId ?? null)
          : now.sourceId == null &&
              (now.edits.find((e) => e.event === event)?.releasedSourceId ??
                null) === (s.sourceId ?? null),
        'score source'
      );
      scores.push(audit(s.edits, now.edits, event, s.team, now.team));
    }
    requireSame(scores.length === change.scores.length, 'score audit count');
    proofs.push({ game: g.id, audit: mode, scores, evidence: change.evidence });
  }
  requireSame(proofs.length === entry.changes.length, 'game audit count');
  return proofs;
}

async function write(db: PoolClient, entries: Entry[], undo: boolean) {
  const games = entries.flatMap((e) => e.changes);
  const scores = games.flatMap((g) =>
    g.scores.map((s) => ({
      game: g.game,
      score: s.score,
      player: s.player,
      team: s.team,
    }))
  );
  const from = undo ? TeamType.HeadToHead : TeamType.TeamVs;
  const to = undo ? TeamType.TeamVs : TeamType.HeadToHead;
  const mode = await db.query(
    'UPDATE games SET team_type=$1 WHERE id=ANY($2::int[]) AND team_type=$3',
    [to, games.map((g) => g.game), from]
  );
  requireSame(mode.rowCount === games.length, 'game count');
  const sides = await db.query(
    `
    UPDATE game_scores s SET team=CASE WHEN $1 THEN x.team ELSE 0 END
    FROM jsonb_to_recordset($2::jsonb) AS x(game int,score int,player int,team int)
    WHERE s.game_id=x.game AND s.id=x.score AND s.player_id=x.player
      AND x.team IN (1,2) AND s.team=CASE WHEN $1 THEN 0 ELSE x.team END`,
    [undo, JSON.stringify(scores)]
  );
  requireSame(sides.rowCount === scores.length, 'score count');
  const {
    rows: [{ event }],
  } = await db.query<{ event: string }>(
    'SELECT public.resolve_audit_event_id(NULL)::text AS event'
  );
  return { event, games: games.length, scores: scores.length };
}

async function batch(
  db: PoolClient,
  cache: SourceCache,
  hash: string,
  entries: Entry[],
  undo: boolean
) {
  const ids = entries.map((e) => e.match);
  await db.query('BEGIN');
  try {
    await db.query("SET LOCAL TIME ZONE 'UTC'");
    await db.query("SET LOCAL lock_timeout='5s'");
    await db.query('SET LOCAL jit=off');
    await db.query("SELECT set_config('otr.audit_user_id','',true)");
    await lockMatches(db, ids);
    const history = await db.query<{
      match_id: number;
      after_hash: string;
      rollback_event_id: string | null;
      queued_issue: boolean;
    }>(
      'SELECT match_id,after_hash,rollback_event_id,queued_issue FROM native_mode_restorations WHERE plan_hash=$1 AND match_id=ANY($2::int[]) FOR UPDATE',
      [hash, ids]
    );
    const existing = new Map(history.rows.map((r) => [r.match_id, r]));
    const pending = entries.filter((e) =>
      undo
        ? existing.has(e.match) &&
          existing.get(e.match)!.rollback_event_id === null
        : !existing.has(e.match)
    );
    const read = await readMatches(
      db,
      pending.map((e) => e.match)
    );
    const before = new Map(read.map((m) => [m.id, m]));
    const live = new Map(
      undo ? [] : (await propose(read, cache)).map((e) => [e.match, e])
    );
    const stale: number[] = [];
    const ready = pending.filter((e) => {
      const match = before.get(e.match);
      const valid =
        match &&
        (undo
          ? digest(JSON.stringify(match)) === existing.get(e.match)!.after_hash
          : JSON.stringify(e) === JSON.stringify(live.get(e.match)));
      if (!valid) stale.push(e.match);
      return valid;
    });
    const counts = {
      matches: ready.length,
      games: 0,
      scores: 0,
      skipped: entries.length - pending.length,
      stale,
    };
    if (ready.length) {
      const hasLinks = read.some((m) =>
        m.games.some((g) =>
          [g, ...g.scores].some(
            (row) => !!row.sourceId || row.edits.some((e) => e.releasedSourceId)
          )
        )
      );
      await db.query(
        "SELECT set_config('otr.native_plan',$1,true),set_config('otr.native_links',$2,true)",
        [hash, hasLinks ? 'on' : 'off']
      );
      const { event, games, scores } = await write(db, ready, undo);
      counts.games = games;
      counts.scores = scores;
      const eventIds = ready.map((e) => e.match);
      const issues = ready
        .filter((e) =>
          undo ? existing.get(e.match)!.queued_issue : e.rosterIssue
        )
        .map((e) => e.match);
      const queued = undo
        ? await db.query(
            "DELETE FROM match_roster_issues WHERE match_id=ANY($1::int[]) AND reason='restoration' RETURNING match_id",
            [issues]
          )
        : await db.query(
            "INSERT INTO match_roster_issues(match_id,reason) SELECT unnest($1::int[]),'restoration' ON CONFLICT DO NOTHING RETURNING match_id",
            [issues]
          );
      const added = new Set(queued.rows.map((r) => r.match_id));
      const after = new Map(
        (await readMatches(db, eventIds)).map((m) => [m.id, m])
      );
      const records = ready.map((e) => {
        const current = after.get(e.match)!;
        const audits = verify(before.get(e.match)!, current, e, event, undo);
        return {
          id: e.match,
          tournament: e.tournament,
          hash: digest(JSON.stringify(current)),
          queued: added.has(e.match),
          audits,
        };
      });
      if (undo) {
        const result = await db.query(
          `UPDATE native_mode_restorations SET rollback_event_id=$1 WHERE plan_hash=$2 AND match_id=ANY($3::int[]) AND rollback_event_id IS NULL`,
          [event, hash, eventIds]
        );
        requireSame(result.rowCount === ready.length, 'rollback count');
      } else {
        await db.query(
          `INSERT INTO native_mode_restorations(plan_hash,match_id,tournament_id,event_id,after_hash,queued_issue,audits)
          SELECT $1,x.id,x.tournament,$2,x.hash,x.queued,x.audits
          FROM jsonb_to_recordset($3::jsonb) x(id int,tournament int,hash text,queued boolean,audits jsonb)`,
          [hash, event, JSON.stringify(records)]
        );
      }
    }
    await db.query('COMMIT');
    return counts;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

/** Resume at the next uncommitted match, including after a crash. Never
 * replay a compensated row on the same approval. */
export async function restore(
  db: PoolClient,
  cache: SourceCache,
  path: string,
  expected: string,
  undo = false,
  limit = Infinity
): Promise<Progress> {
  const { hash, entries } = await approvedManifest(path, expected);
  const stats: Progress = {
    matches: 0,
    games: 0,
    scores: 0,
    batches: 0,
    skipped: 0,
    stale: [],
  };
  for (
    let offset = 0;
    offset < entries.length && stats.batches < limit;
    offset += batchSize
  ) {
    const part = await batch(
      db,
      cache,
      hash,
      entries.slice(offset, offset + batchSize),
      undo
    );
    stats.matches += part.matches;
    stats.games += part.games;
    stats.scores += part.scores;
    stats.stale.push(...part.stale);
    stats.skipped += part.skipped;
    if (part.matches > 0) stats.batches++;
  }
  return stats;
}
