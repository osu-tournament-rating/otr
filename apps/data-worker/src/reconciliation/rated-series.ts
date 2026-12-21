import type { PoolClient } from 'pg';
import { VerificationStatus, type TeamType } from '@otr/core/osu';
import type { RosterSides } from '@otr/core/osu/roster';
import { inferTournament } from '@otr/core/osu/inference';

type Play = {
  maximum: number | null;
  mode: TeamType;
  decision: RosterSides | null;
  mid: number;
  gid: number;
  tid: number;
  pid: number;
  score: number;
  team: number;
  rated: boolean;
  matchRated: boolean;
};

export const filter = `FROM matches m WHERE m.tournament_id=ANY($1::int[]) AND m.verification_status=$2
  AND EXISTS(SELECT FROM rating_adjustments a WHERE a.match_id=m.id)`;

export async function ratedSeries(db: PoolClient, ids: number[]) {
  const params = [ids, VerificationStatus.Verified];
  const plays = await db.query<Play>(
    `SELECT m.id mid,m.tournament_id tid,t.max_roster_size maximum,g.id gid,s.player_id pid,s.score,s.team,g.team_type mode,m.roster_resolution decision,
     EXISTS(SELECT FROM rating_adjustments a WHERE a.match_id=m.id) AS "matchRated",
     EXISTS(SELECT FROM rating_adjustments a WHERE a.match_id=m.id AND a.player_id=s.player_id) rated
     FROM matches m JOIN tournaments t ON t.id=m.tournament_id
     JOIN games g ON g.match_id=m.id JOIN game_scores s ON s.game_id=g.id
     WHERE m.tournament_id=ANY($1::int[]) AND m.verification_status=$2 AND g.verification_status=$2 AND s.verification_status=$2 ORDER BY m.id,g.id,s.id`,
    params
  );

  const input = [...Map.groupBy(plays.rows, (p) => p.mid)].flatMap(
    ([mid, all]) => {
      const counted = [...Map.groupBy(all, (p) => p.gid).values()].filter(
        (scores) => scores.length >= 2
      );
      if (!counted.length) return [];
      const games = counted.map((scores) => ({
        teamType: scores[0]!.mode,
        scores: scores.map((p) => ({
          playerId: p.pid,
          team: p.team,
          score: p.score,
        })),
      }));
      return [
        {
          mid,
          tid: all[0]!.tid,
          counted,
          all,
          games,
          decision: all[0]!.decision,
          id: mid,
          maximum: all[0]!.maximum,
        },
      ];
    }
  );
  return [...Map.groupBy(input, (m) => m.tid).values()].flatMap((series) => {
    const solved = inferTournament(series, series[0]!.maximum);
    const played = series.filter((m) => m.all[0]!.matchRated);
    const active = new Set(
      played.flatMap((m) => m.counted.flat().map((p) => p.pid))
    );
    const teams = new Map<number, number[]>();
    for (const group of solved.groups) {
      const members = group.filter((p) => active.has(p));
      for (const id of members) teams.set(id, members);
    }
    return played.map((m) => {
      const outcome = solved.matches.get(m.id);
      return {
        ...m,
        teams,
        expected: outcome?.sides
          ? { sides: outcome.sides, native: outcome.native }
          : null,
      };
    });
  });
}
export async function unresolvedSeries(db: PoolClient, ids: number[]) {
  const issues: number[] = [];
  for (let i = 0; i < ids.length; i += 16) {
    const series = await ratedSeries(db, ids.slice(i, i + 16));
    for (const m of series) if (!m.expected) issues.push(m.mid);
  }
  return issues;
}
