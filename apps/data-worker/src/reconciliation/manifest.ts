import { createHash } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import type { Entry, Match } from './types';
import { compare, digest } from './evidence';
import { boundedMatches, readMatches } from './reader';
import type { SourceCache } from './source-cache';

const header = JSON.stringify({
  format: 'otr-native-mode-v1',
  from: 2,
  to: 0,
  team: 0,
});
export const batchSize = 64;
export async function propose(matches: Match[], cache: SourceCache) {
  return Promise.all(
    matches.map(async (m) =>
      compare(
        m,
        m.isLazer ? undefined : await cache.get(m.osuId),
        cache.unchanged
      )
    )
  );
}

/** A single DB snapshot. The complete, closed plan is the unit of approval. */
export async function plan(
  db: PoolClient,
  cache: SourceCache,
  path: string,
  tournament?: number
) {
  const file = await open(path, 'wx', 0o600);
  const sha = createHash('sha256');
  const write = async (s: string) => {
    sha.update(s);
    await file.writeFile(s);
  };
  const summary = {
    matches: 0,
    eligibleMatches: 0,
    games: 0,
    scores: 0,
    byEvidence: {} as Record<string, number>,
    unchanged: {} as Record<string, number>,
    issues: [] as number[],
  };
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await db.query("SET LOCAL TIME ZONE 'UTC'");
    await db.query('SET LOCAL jit=off');
    const ids = await boundedMatches(db, tournament);
    await write(header + '\n');
    for (let offset = 0; offset < ids.length; offset += batchSize) {
      const matches = await readMatches(
        db,
        ids.slice(offset, offset + batchSize)
      );
      const entries = await propose(matches, cache);
      for (const e of entries) {
        summary.matches++;
        if (e.changes.length) summary.eligibleMatches++;
        if (e.rosterIssue) summary.issues.push(e.match);
        for (const c of e.changes) {
          summary.games++;
          summary.scores += c.scores.length;
          summary.byEvidence[c.evidence] =
            (summary.byEvidence[c.evidence] ?? 0) + 1;
        }
        for (const h of e.held)
          summary.unchanged[h.reason] = (summary.unchanged[h.reason] ?? 0) + 1;
      }
      await write(entries.map((e) => JSON.stringify(e) + '\n').join(''));
    }
    await db.query('COMMIT');
    await write(JSON.stringify({ summary }) + '\n');
    await file.sync();
    return { hash: sha.digest('hex'), ...summary };
  } catch (e) {
    await db.query('ROLLBACK');
    throw e;
  } finally {
    await file.close();
  }
}

export async function approvedManifest(path: string, expected: string) {
  // Parse the same bytes that were checked. A swapped or truncated file
  // must not lead to a partial restore.
  const bytes = await readFile(path);
  const hash = digest(bytes);
  if (hash !== expected) throw new Error('Plan checksum mismatch');
  const ids = new Set<number>();
  let offset = 0;
  function next() {
    const end = bytes.indexOf(10, offset);
    if (end === -1) throw new Error('Incomplete plan');
    const row = bytes.toString('utf8', offset, end);
    offset = end + 1;
    return row;
  }
  if (next() !== header) throw new Error('Unsupported plan');
  const entries: Entry[] = [];
  const tournaments = new Set<number>();
  let count = 0;
  for (;;) {
    const row = next();
    if (offset === bytes.length) {
      const footer = JSON.parse(row);
      if (
        footer.summary?.matches !== ids.size ||
        footer.summary.games !== count
      )
        throw new Error('Incomplete plan');
      break;
    }
    const entry = JSON.parse(row) as Entry;
    if (
      !Number.isSafeInteger(entry.tournament) ||
      entry.tournament <= 0 ||
      !Number.isSafeInteger(entry.match) ||
      entry.match <= 0 ||
      ids.has(entry.match) ||
      !Array.isArray(entry.changes)
    )
      throw new Error('Invalid or duplicate match');
    ids.add(entry.match);
    tournaments.add(entry.tournament);
    if (entry.changes.length) {
      entries.push(entry);
      count += entry.changes.length;
    }
  }
  return { entries, hash, tournaments: [...tournaments] };
}
