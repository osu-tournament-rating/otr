import type { PoolClient } from 'pg';
import { JobQueue, JobStatus } from '@otr/core/jobs';
import { Team, VerificationStatus } from '@otr/core/osu';
import { correlation, transaction } from './gate';

import { filter, ratedSeries } from './rated-series';
type Side = { id: number; roster: number[]; score: number; team: number };
type RecordCounts = { played: number; wins: number; losses: number };
type PlayerRow = RecordCounts & { id: number; pid: number; peers: number[] };
type MatchRow = PlayerRow & { opponents: number[]; won: boolean };
type TournamentRow = PlayerRow & { matches: number; won: number; lost: number };
const zero = (): RecordCounts => ({ played: 0, wins: 0, losses: 0 });
const same = (a: number[], b: Set<number>) =>
  a.length === b.size &&
  new Set(a).size === a.length &&
  a.every((id) => b.has(id));
const matches = (a: RecordCounts, b: RecordCounts) =>
  a.played === b.played && a.wins === b.wins && a.losses === b.losses;

function requireResult(pass: unknown, detail: string): asserts pass {
  if (!pass) throw new Error('Unexpected statistics result for ' + detail);
}
/** Recount points from verified scores, independently of the statistics
 * calculator. A draw awards no game or match win to either side. */
async function checkBatch(db: PoolClient, ids: number[]) {
  const params = [ids, VerificationStatus.Verified];
  const series = await ratedSeries(db, ids);
  const perGame = Map.groupBy(
    (
      await db.query<Side>(
        `SELECT r.game_id id,r.roster,r.score,r.team FROM game_rosters r
     JOIN games g ON g.id=r.game_id WHERE g.match_id IN(SELECT m.id ${filter})`,
        params
      )
    ).rows,
    (r) => r.id
  );
  const perMatch = Map.groupBy(
    (
      await db.query<Side>(
        `SELECT match_id id,roster,score,team FROM match_rosters
     WHERE match_id IN(SELECT m.id ${filter})`,
        params
      )
    ).rows,
    (r) => r.id
  );
  const players = Map.groupBy(
    (
      await db.query<MatchRow>(
        `SELECT match_id id,player_id pid,teammate_ids peers,opponent_ids opponents,
     won,games_played played,games_won wins,games_lost losses FROM player_match_stats WHERE match_id IN(SELECT m.id ${filter})`,
        params
      )
    ).rows,
    (r) => r.id
  );
  const summary = new Map<
    string,
    RecordCounts & {
      matches: number;
      won: number;
      lost: number;
      peers: Set<number>;
    }
  >();
  let duels = 0,
    rotations = 0,
    games = 0;
  for (const { mid, all, counted, expected, teams } of series) {
    const sides = perMatch.get(mid) ?? [];
    const stats = players.get(mid) ?? [];
    const active = new Set(counted.flat().map((s) => s.pid));
    requireResult(
      sides.length === 2 &&
        same(
          sides.flatMap((s) => s.roster),
          active
        ) &&
        same(
          stats.map((p) => p.pid),
          active
        ),
      'match ' + mid
    );
    requireResult(
      expected &&
        expected.sides.every((side, index) =>
          sides.some(
            (s) =>
              s.team ===
                (expected.native
                  ? index === 0
                    ? Team.Red
                    : Team.Blue
                  : Team.NoTeam) && same(s.roster, new Set(side))
          )
        ),
      'roster membership in match ' + mid
    );
    const first = new Set(sides[0]!.roster);
    const points = [0, 0];
    const records = new Map<number, RecordCounts>();
    for (const scores of counted) {
      const [a, b] = scores;
      const stored = perGame.get(a!.gid) ?? [];
      requireResult(
        scores.length === 2 &&
          first.has(a!.pid) !== first.has(b!.pid) &&
          stored.length === 2 &&
          scores.every((p) =>
            stored.some(
              (r) =>
                r.roster.length === 1 &&
                r.roster[0] === p.pid &&
                r.team === p.team &&
                r.score === p.score
            )
          ),
        'game ' + a!.gid
      );
      for (const p of scores) {
        const record = records.get(p.pid) ?? zero();
        records.set(p.pid, record);
        record.played++;
        const other = p === a ? b! : a!;
        if (p.score > other.score) {
          record.wins++;
          const index = first.has(p.pid) ? 0 : 1;
          points[index] = points[index]! + 1;
        } else if (p.score < other.score) record.losses++;
      }
      games++;
      perGame.delete(a!.gid);
    }
    if (active.size === 2) duels++;
    else rotations++;
    requireResult(
      sides.every((s, i) => s.score === points[i]),
      'match score ' + mid
    );
    const rated = new Set(all.filter((s) => s.rated).map((s) => s.pid));
    for (const row of stats) {
      const index = first.has(row.pid) ? 0 : 1;
      const own = points[index]!,
        opponent = points[1 - index]!;
      const peers = new Set(
        sides[index]!.roster.filter((id) => id !== row.pid)
      );
      const actual = records.get(row.pid)!;
      requireResult(
        matches(row, actual) &&
          row.won === own > opponent &&
          same(row.peers, peers) &&
          same(row.opponents, new Set(sides[1 - index]!.roster)),
        'player ' + row.pid + ' in match ' + mid
      );
      if (!rated.has(row.pid)) continue;
      const key = all[0]!.tid + '/' + row.pid;
      const total = summary.get(key) ?? {
        ...zero(),
        matches: 0,
        won: 0,
        lost: 0,
        peers: new Set<number>(),
      };
      summary.set(key, total);
      total.matches++;
      if (own > opponent) total.won++;
      else if (own < opponent) total.lost++;
      total.played += actual.played;
      total.wins += actual.wins;
      total.losses += actual.losses;
      for (const id of teams.get(row.pid) ?? [])
        if (id !== row.pid) total.peers.add(id);
    }
    perMatch.delete(mid);
    players.delete(mid);
  }
  requireResult(
    !perMatch.size && !perGame.size && !players.size,
    'leftover rosters or match records'
  );
  const rows = await db.query<TournamentRow>(
    `SELECT tournament_id id,player_id pid,teammate_ids peers,
   matches_played matches,matches_won won,matches_lost lost,games_played played,games_won wins,games_lost losses
   FROM player_tournament_stats WHERE tournament_id=ANY($1::int[])`,
    [ids]
  );
  for (const row of rows.rows) {
    const key = row.id + '/' + row.pid;
    const total = summary.get(key);
    requireResult(
      total &&
        matches(row, total) &&
        total.matches === row.matches &&
        total.won === row.won &&
        total.lost === row.lost &&
        same(row.peers, total.peers),
      'tournament/player ' + key
    );
    summary.delete(key);
  }
  requireResult(!summary.size, 'missing tournament records');
  return { duels, rotations, games };
}

export async function checkResults(db: PoolClient, hash: string) {
  return transaction(db, false, async () => {
    const compensated = await db.query(
      'SELECT 1 FROM native_mode_restorations WHERE plan_hash=$1 AND rollback_event_id IS NOT NULL LIMIT 1',
      [hash]
    );
    if (compensated.rowCount)
      throw new Error('Statistics publication was compensated');
    const receipt = await db.query<{ tournament_ids: number[] }>(
      'SELECT tournament_ids FROM native_mode_publications WHERE plan_hash=$1',
      [hash]
    );
    const ids = receipt.rows[0]?.tournament_ids;
    if (!ids) throw new Error('No publication for this plan');
    const jobs = await db.query<{ tournament_id: number; status: number }>(
      'SELECT tournament_id,status FROM jobs WHERE queue=$1 AND correlation_id=$2',
      [JobQueue.TournamentStats, correlation(hash)]
    );
    if (
      !same(
        jobs.rows.map((j) => j.tournament_id),
        new Set(ids)
      ) ||
      jobs.rows.some((j) => j.status !== JobStatus.Succeeded)
    )
      throw new Error(
        'Statistics jobs unfinished, failed or no longer retained'
      );
    const result = {
      tournaments: ids.length,
      duels: 0,
      rotations: 0,
      games: 0,
    };
    for (let i = 0; i < ids.length; i += 16) {
      const chunk = await checkBatch(db, ids.slice(i, i + 16));
      result.duels += chunk.duels;
      result.rotations += chunk.rotations;
      result.games += chunk.games;
    }
    return result;
  });
}
