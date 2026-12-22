import { unresolvedSeries } from './rated-series';
import { readFile, writeFile } from 'node:fs/promises';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';
import { JobQueue, enqueueJobs } from '@otr/core/jobs';
import { TeamType, VerificationStatus } from '@otr/core/osu';
import type { nativeModeRestorations } from '@otr/core/db/schema';
import { approvedManifest, batchSize } from './manifest';
import { corpus, ratings } from './fingerprints';
import { digest } from './evidence';
import { readMatches } from './reader';
import type { Edit, Entry, Match } from './types';

type Proof = typeof nativeModeRestorations.$inferSelect;
export type Manifest = Awaited<ReturnType<typeof approvedManifest>>;
export type Snapshot = {
  version: 1;
  plan: string;
  data: Awaited<ReturnType<typeof corpus>>;
};

export async function transaction<T>(
  db: PoolClient,
  write: boolean,
  operation: () => Promise<T>
) {
  await db.query(
    'BEGIN ISOLATION LEVEL REPEATABLE READ' + (write ? '' : ' READ ONLY')
  );
  try {
    await db.query("SET LOCAL TIME ZONE 'UTC'");
    await db.query('SET LOCAL jit=off');
    const result = await operation();
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}
export async function capture(
  db: PoolClient,
  manifest: Manifest,
  path: string
) {
  const snapshot = await transaction(db, false, async () => {
    const started = await db.query(
      'SELECT 1 FROM native_mode_restorations WHERE plan_hash=$1 LIMIT 1',
      [manifest.hash]
    );
    if (started.rowCount || !manifest.entries.length)
      throw new Error('Capture requires an unapplied, nonempty plan');
    return {
      version: 1,
      plan: manifest.hash,
      data: await corpus(db, manifest.hash),
    };
  });
  const bytes = JSON.stringify(snapshot) + '\n';
  await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
  return {
    snapshot: digest(bytes),
    counts: Object.fromEntries(
      Object.entries(snapshot.data).map(([k, v]) => [k, v.count])
    ),
  };
}

function compareDigests(
  actual: Record<string, { count: number; sha256: string }>,
  expected: typeof actual
) {
  const changed = Object.keys(actual).filter(
    (k) =>
      expected[k]?.sha256 !== actual[k]!.sha256 ||
      expected[k]?.count !== actual[k]!.count
  );
  if (changed.length)
    throw new Error('Unexpected changes in ' + changed.join(', '));
}

export async function ratingCheck(db: PoolClient, path: string, save = false) {
  const result = await transaction(db, false, () => ratings(db));
  if (!result.current.count || !result.adjustments.count)
    throw new Error('No rebuilt ratings to compare');
  if (save)
    await writeFile(path, JSON.stringify(result) + '\n', {
      mode: 0o600,
      flag: 'wx',
    });
  else compareDigests(result, JSON.parse(await readFile(path, 'utf8')));
  return result;
}

function exactAudit(
  edits: Edit[],
  event: number,
  id: number,
  before: number,
  after: number
) {
  const found = edits.filter((e) => e.event === String(event));
  const a = found[0];
  return (
    found.length === 1 &&
    a?.id === id &&
    !a.attributed &&
    !a.created &&
    a.before === String(before) &&
    a.after === String(after)
  );
}

function checkMatch(m: Match, entry: Entry, proof: Proof) {
  if (
    entry.tournament !== proof.tournamentId ||
    proof.audits.length !== entry.changes.length ||
    digest(JSON.stringify(m)) !== proof.afterHash
  )
    throw new Error('Changed restoration for match ' + entry.match);
  for (const [i, change] of entry.changes.entries()) {
    const g = m.games.find((g) => g.id === change.game);
    const link = proof.audits[i]!;
    if (
      !g ||
      g.mode !== TeamType.HeadToHead ||
      g.osuId !== change.osuGame ||
      link.game !== g.id ||
      link.evidence !== change.evidence ||
      !exactAudit(
        g.edits,
        proof.eventId,
        link.audit,
        TeamType.TeamVs,
        TeamType.HeadToHead
      ) ||
      link.scores.length !== change.scores.length
    )
      throw new Error('Invalid restoration audit for game ' + change.game);
    for (const [j, p] of change.scores.entries()) {
      const s = g.scores.find((s) => s.id === p.score);
      if (
        !s ||
        s.playerId !== p.player ||
        s.osuPlayerId !== p.osuPlayer ||
        s.team !== 0 ||
        !exactAudit(s.edits, proof.eventId, link.scores[j]!, p.team, 0)
      )
        throw new Error('Invalid restoration audit for score ' + p.score);
    }
  }
}

async function checkProgress(
  db: PoolClient,
  manifest: Manifest,
  canary: boolean
) {
  const { rows } = await db.query<Proof>(
    `SELECT match_id AS "matchId",tournament_id AS "tournamentId",
    event_id AS "eventId",rollback_event_id AS "rollbackEventId",after_hash AS "afterHash",audits
    FROM native_mode_restorations WHERE plan_hash=$1`,
    [manifest.hash]
  );
  const index = new Map(rows.map((r) => [r.matchId, r]));
  const selected = manifest.entries.filter((e) => index.has(e.match));
  const pending = manifest.entries.length - selected.length;
  if (
    !selected.length ||
    selected.length !== rows.length ||
    rows.some((r) => r.rollbackEventId !== null) ||
    (!canary && pending)
  )
    throw new Error('Missing, unexpected or compensated restoration batches');
  let games = 0,
    scores = 0;
  for (let offset = 0; offset < selected.length; offset += batchSize) {
    const part = selected.slice(offset, offset + batchSize);
    const matches = await readMatches(
      db,
      part.map((e) => e.match)
    );
    const current = new Map(matches.map((m) => [m.id, m]));
    for (const e of part) {
      const m = current.get(e.match);
      if (!m) throw new Error('Missing restored match ' + e.match);
      checkMatch(m, e, index.get(e.match)!);
      games += e.changes.length;
      for (const c of e.changes) scores += c.scores.length;
    }
  }
  return { matches: selected.length, games, scores, pending };
}

export const correlation = (hash: string) => 'native-mode:' + hash;

async function publishJobs(
  db: PoolClient,
  manifest: Manifest,
  snapshotHash: string
) {
  // Include mixed and merged match results even when their source fields
  // needed no changes. An unresolved roster keeps its last complete stats.
  const { rows } = await db.query<{ id: number; held: boolean }>(
    `SELECT t.id,
    EXISTS(SELECT FROM matches m JOIN match_roster_issues i ON i.match_id=m.id
      WHERE m.tournament_id=t.id AND m.verification_status=$2 AND i.reason NOT IN ('statistics','restoration')) AS held
    FROM tournaments t WHERE t.id=ANY($1::int[]) AND t.lobby_size=1 AND t.verification_status=$2
      AND EXISTS(SELECT FROM matches m JOIN rating_adjustments a ON a.match_id=m.id
        WHERE m.tournament_id=t.id AND m.verification_status=$2)
    ORDER BY t.id`,
    [manifest.tournaments, VerificationStatus.Verified]
  );
  // Unchanged native TeamVs games can still have overlapping sides.
  // Populate the queue even on a fresh install with no prior stats jobs.
  const held = new Set(rows.filter((t) => t.held).map((t) => t.id));
  const missing = await unresolvedSeries(
    db,
    rows.map((t) => t.id)
  );
  if (missing.length) {
    const issues = await db.query<{ tournament_id: number }>(
      `WITH added AS (
      INSERT INTO match_roster_issues(match_id,reason)
      SELECT id,'statistics' FROM matches WHERE id=ANY($1::int[]) ON CONFLICT DO NOTHING RETURNING match_id
    ) SELECT DISTINCT m.tournament_id FROM matches m WHERE m.id=ANY($1::int[])`,
      [missing]
    );
    for (const r of issues.rows) held.add(r.tournament_id);
  }
  const ids = rows.filter((t) => !held.has(t.id)).map((t) => t.id);
  const deferred = [...held];
  const receipt = await db.query(
    `INSERT INTO native_mode_publications(plan_hash,snapshot_hash,tournament_ids)
     VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
    [manifest.hash, snapshotHash, ids]
  );
  if (!receipt.rowCount) return { queued: 0, deferred };
  await enqueueJobs(
    drizzle(db),
    JobQueue.TournamentStats,
    ids.map((tournamentId) => ({
      payload: { tournamentId },
      tournamentId,
      correlationId: correlation(manifest.hash),
    }))
  );
  return { queued: ids.length, deferred };
}

export async function validate(
  db: PoolClient,
  manifest: Manifest,
  path: string,
  mode: 'canary' | 'verify' | 'publish' | 'reverted',
  approval?: string
) {
  const bytes = await readFile(path);
  const baseline = JSON.parse(bytes.toString()) as Snapshot;
  if (baseline.version !== 1 || baseline.plan !== manifest.hash)
    throw new Error('Snapshot belongs to another plan');
  const hash = digest(bytes);
  const publish = mode === 'publish';
  if (publish && approval !== hash)
    throw new Error('Snapshot checksum mismatch');
  return transaction(db, publish, async () => {
    if (mode === 'reverted') {
      const q = await db.query(
        `SELECT count(*)::int total,count(*) FILTER (WHERE rollback_event_id IS NULL)::int remaining
        FROM native_mode_restorations WHERE plan_hash=$1`,
        [manifest.hash]
      );
      if (!q.rows[0].total || q.rows[0].remaining)
        throw new Error('Rollback incomplete');
      compareDigests(await corpus(db, manifest.hash), baseline.data);
      return { compensated: q.rows[0].total };
    }
    const totals = await checkProgress(db, manifest, mode === 'canary');
    compareDigests(await corpus(db, manifest.hash), baseline.data);
    return {
      ...totals,
      ...(publish ? await publishJobs(db, manifest, hash) : {}),
    };
  });
}
