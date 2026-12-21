import { DataFetchStatus } from '@otr/core/db/data-fetch-status';
import type { PoolClient } from 'pg';
import type { Game, Match } from './types';

/** Only these static column names go into the query. Bind every value. */
function auditHistory(kind: 'game' | 'score') {
  const game = kind === 'game';
  const table = game ? 'game_audits' : 'game_score_audits';
  const row = game ? 'g' : 's';
  const [field, link, identity] = game
    ? [
        ['team_type', 'teamType'],
        ['match_id', 'matchId'],
        ['osu_id', 'osuId'],
      ]
    : [['team'], ['game_id', 'gameId'], ['player_id', 'playerId']];
  const change = (
    keys: string[],
    side: 'originalValue' | 'newValue',
    audit: 'a' | 'move' = 'a'
  ) => {
    const legacy = side === 'newValue' ? 'NewValue' : 'OriginalValue';
    return (
      'coalesce(' +
      keys
        .flatMap((k) =>
          [side, legacy].map(
            (v) => audit + ".changes#>>'{" + k + ',' + v + "}'"
          )
        )
        .join(',') +
      ')'
    );
  };
  // A merge clears the deleted child's reference_id. Its reference_id_lock
  // survives. Older moves may be recorded only on the game, so also check
  // the original match IDs from its move audits.
  const fetched = game
    ? `EXISTS(SELECT FROM match_audits ma
    WHERE ma.reference_id_lock=ANY(ARRAY(
      SELECT g.match_id
      UNION ALL SELECT mm.merged_match_id FROM match_merges mm WHERE mm.match_id=g.match_id
      UNION ALL SELECT ${change(link!, 'originalValue', 'move')}::int
        FROM game_audits move WHERE move.reference_id=g.id AND move.action_type=1
        AND move.changes ?| ARRAY['match_id','matchId']
    ))
    AND ma.action_type=1 AND (ma.event_id=a.event_id OR ma.created=a.created)
    AND coalesce(ma.changes#>>'{data_fetch_status,newValue}',ma.changes#>>'{data_fetch_status,NewValue}',
      ma.changes#>>'{dataFetchStatus,newValue}',ma.changes#>>'{dataFetchStatus,NewValue}')='${DataFetchStatus.Fetched}')`
    : 'false';
  return `coalesce((SELECT json_agg(json_build_object(
    'fetched',${fetched},
    'converted',a.changes#>>'{${field![0]},modification}'='conversion',
    'nativeRollback',a.changes#>>'{${field![0]},nativeRollback}'='true',
    'releasedSourceId',a.changes#>'{${field![0]},releasedSourceId}',
    'id',a.id,'at',(extract(epoch FROM a.created)*1000000)::bigint,'event',a.event_id::text,
    'attributed',a.action_user_id IS NOT NULL,'created',a.action_type=0,
    'before',${change(field!, 'originalValue')},'after',${change(field!, 'newValue')},
    'movedFrom',CASE WHEN a.action_type=1 THEN ${change(link!, 'originalValue')} END,
    'movedTo',CASE WHEN a.action_type=1 THEN ${change(link!, 'newValue')} END,
    'identityChange',a.action_type=1 AND ${change(identity!, 'originalValue')} IS DISTINCT FROM ${change(identity!, 'newValue')}
  ) ORDER BY a.created,a.id) FROM ${table} a
  WHERE a.reference_id=${row}.id AND (
    (a.action_type=0 AND a.changes ?| ARRAY['${field!.join("','")}']) OR
    (a.action_type=1 AND a.changes ?| ARRAY['${[...field!, ...link!, ...identity!].join("','")}'])
  )), '[]'::json)`;
}

// A version includes all fields, including ones this tool never updates.
// The second part can be checked separately after the one authorized edit.
const hash = (value: string) =>
  `encode(sha256(convert_to((${value})::text,'UTF8')),'hex')`;
const version = (row: 's' | 'g', column: 'team' | 'team_type') =>
  `${row}.xmin::text||':'||${hash('to_jsonb(' + row + ")-'" + column + "'")}`;

// Source rows from the retired converter and an initial refetch can
// establish the original field. A different or unknown value stays locked.
function observation(game: boolean) {
  const alias = game ? 'g' : 's';
  const field = game ? 'team_type' : 'team';
  const prefix = game ? 'game' : 'game_score';
  return `(SELECT CASE WHEN a.action_type=1 AND a.reference_id=x.object_id AND a.reference_id_lock=x.object_id
    AND a.changes#>'{${field},newSource,value}'='0'::jsonb AND a.changes#>>'{${field},modification}' IN ('conversion','preserve','refresh')
    THEN a.id ELSE -1 END FROM ${prefix}_sources x JOIN ${prefix}_audits a ON a.id=x.audit_id
    WHERE x.object_id=${alias}.id AND x.field='${field}')`;
}
const plays = `
SELECT g.match_id AS "matchId",g.id,g.osu_id::float8 AS "osuId",g.team_type AS mode,
  g.verification_status AS status, b.osu_id::float8 AS beatmap, (g.updated at time zone 'UTC')::text AS updated,
  ${version('g', 'team_type')} AS version,
  ${observation(true)} AS "sourceId",
  EXISTS(SELECT FROM game_modifications WHERE object_id=g.id AND field='team_type') AS locked,
  ${auditHistory('game')} AS edits,
  coalesce((SELECT json_agg(json_build_object(
    'id',s.id,'playerId',s.player_id,'osuPlayerId',p.osu_id,'team',s.team,'status',s.verification_status,
    'updated',(s.updated at time zone 'UTC')::text,'created',CASE WHEN isfinite(s.created) THEN (extract(epoch FROM s.created)*1000000)::bigint END,
    'sourceId',${observation(false)},
    'locked',EXISTS(SELECT FROM game_score_modifications WHERE object_id=s.id AND field='team')
          OR EXISTS(SELECT FROM moved_scores WHERE score_id=s.id),
    'version',${version('s', 'team')},'edits',${auditHistory('score')}
  ) ORDER BY s.id)
  FROM game_scores s JOIN players p ON p.id=s.player_id WHERE s.game_id=g.id),'[]'::json) AS scores
FROM games g LEFT JOIN beatmaps b ON b.id=g.beatmap_id
WHERE g.match_id=ANY($1::int[]) ORDER BY g.match_id,g.id`;

export async function readMatches(
  db: PoolClient,
  ids: number[]
): Promise<Match[]> {
  if (!ids.length) return [];
  const matches = await db.query<Match>(
    `
    SELECT m.id, m.osu_id::float8 AS "osuId",m.is_lazer AS "isLazer",m.tournament_id AS "tournamentId",
      m.roster_resolution AS decision,m.verification_status AS status,t.verification_status AS "tournamentStatus",
      -- Automatic queue entries can be reconciled by a stats run. Only
      -- a new explicit hold should stop compensation of unchanged rows.
      t.lobby_size AS "lobbySize",CASE WHEN q.reason IN ('statistics','restoration') THEN NULL ELSE q.reason END AS issue,
      ${hash('jsonb_build_array(m,m.xmin::text,t,t.xmin::text,r.pending,r.match_id)')} AS version
    FROM matches m JOIN tournaments t ON m.tournament_id=t.id LEFT JOIN match_roster_issues q ON q.match_id=m.id
    LEFT JOIN legacy_refetches r ON r.match_id=m.id WHERE m.id=ANY($1::int[]) ORDER BY m.id`,
    [ids]
  );
  const rows = await db.query<Game & { matchId: number }>(plays, [ids]);
  const groups = Map.groupBy(rows.rows, (g) => g.matchId);
  return matches.rows.map((m) => ({ ...m, games: groups.get(m.id) ?? [] }));
}

export async function lockMatches(db: PoolClient, ids: number[]) {
  // Lock the same parents and in the same order as the admin and refetch
  // writers. Never race the insertion of another score or game.
  await db.query(
    'SELECT id FROM tournaments WHERE id IN (SELECT tournament_id FROM matches WHERE id=ANY($1::int[])) ORDER BY id FOR UPDATE',
    [ids]
  );
  await db.query(
    'SELECT id FROM matches WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE',
    [ids]
  );
  await db.query(
    'SELECT id FROM games WHERE match_id=ANY($1::int[]) ORDER BY id FOR UPDATE',
    [ids]
  );
  await db.query(
    'SELECT s.id FROM game_scores s JOIN games g ON g.id=s.game_id WHERE g.match_id=ANY($1::int[]) ORDER BY s.id FOR UPDATE OF s',
    [ids]
  );
}

export async function boundedMatches(db: PoolClient, tournament?: number) {
  const result = await db.query<{ id: number }>(
    `
    SELECT m.id FROM matches m JOIN tournaments t ON m.tournament_id=t.id
    WHERE t.lobby_size=1 AND ($1::integer IS NULL OR m.tournament_id=$1)
      AND EXISTS(SELECT FROM games g WHERE g.match_id=m.id AND g.team_type=2)
    ORDER BY t.id,m.id`,
    [tournament ?? null]
  );
  return result.rows.map((m) => m.id);
}
