import { eq, sql } from 'drizzle-orm';
import { AuditActionType, Team, TeamType } from '@otr/core/osu';
import { legacyRefetches } from '@otr/core/db/schema';
import type { DatabaseClient } from '../../db';

type Transaction = Parameters<Parameters<DatabaseClient['transaction']>[0]>[0];

type Game = {
  ruleset: number;
  id: number;
  osu_id: string;
  verification_status: number;
};

/** No network operations under these locks. Read decisions only after any
 * competing editor has committed, in match, game, score order. */
export async function prepareRefetch(
  tx: Transaction,
  matchId: number,
  tournamentId: number
) {
  const match = await tx.execute<{
    verification_status: number;
    ruleset: number;
  }>(sql`
    SELECT m.verification_status,t.ruleset FROM matches m
    JOIN tournaments t ON m.tournament_id=t.id
    WHERE m.id=${matchId} AND t.id=${tournamentId} FOR UPDATE OF m`);
  if (!match.rows[0]) throw new Error('Match removed or moved while fetching');

  const games = await tx.execute<Game>(sql`
    SELECT id,osu_id,ruleset,verification_status FROM games WHERE match_id=${matchId}
    ORDER BY id FOR UPDATE`);
  const scores = await tx.execute<{
    game_id: number;
    player_id: number;
    osu_id: string;
  }>(sql`
    SELECT s.game_id,s.player_id,coalesce(m.osu_game_id,g.osu_id) AS osu_id
    FROM game_scores s JOIN games g ON s.game_id=g.id
    LEFT JOIN moved_scores m ON s.id=m.score_id
    WHERE g.match_id=${matchId} ORDER BY s.id FOR UPDATE OF s`);
  const removed = await tx.execute<{
    osu_id: string;
    player_id: number | null;
    destination_game_id: number | null;
  }>(sql`
    SELECT osu_id,NULL AS player_id,destination_game_id FROM removed_games WHERE match_id=${matchId}
    UNION ALL
    SELECT osu_game_id,player_id,NULL FROM removed_scores WHERE match_id=${matchId}`);
  const legacy = await tx.execute<{
    pending: typeof legacyRefetches.$inferSelect.pending;
  }>(sql`
    SELECT pending FROM legacy_refetches WHERE match_id=${matchId}`);
  const snapshot = legacy.rows[0];
  const comparing = snapshot?.pending === null;
  // A pre-migration move can put a different play in the same player's
  // slot. Until its source is known, never apply the parent's discarded
  // score. Lookup is by the indexed, immutable score id.
  const historicalMoves = new Set<string>();
  if (snapshot) {
    const moves = await tx.execute<{ game_id: number; player_id: number }>(sql`
      SELECT s.game_id,s.player_id
      FROM games g JOIN game_scores s ON s.game_id=g.id
      WHERE g.match_id=${matchId}
        AND NOT EXISTS (SELECT FROM moved_scores m WHERE m.score_id=s.id)
        AND EXISTS (
          SELECT FROM game_score_audits a WHERE a.reference_id_lock=s.id
            AND a.action_type=1 AND a.changes ?| ARRAY['game_id','gameId','GameId']
        )`);
    for (const row of moves.rows)
      historicalMoves.add(`${row.game_id}/${row.player_id}`);
  }
  // A new, audited deletion can be explicitly released before an older
  // match's first comparison. Honor that decision only for the named play.
  // A later deletion still wins via removedScores and redirects below.
  const releasedGames = new Set<number>();
  const releasedScores = new Set<string>();
  if (comparing) {
    const releases = await tx.execute<{
      osu_id: string;
      player_id: number | null;
    }>(sql`
      SELECT play."osuGameId" AS osu_id,play."playerId" AS player_id
      FROM match_audits a
      CROSS JOIN LATERAL jsonb_to_recordset(a.changes #> '{excluded_plays,originalValue}')
        AS play("osuGameId" bigint,"playerId" integer,"auditId" integer)
      WHERE a.reference_id=${matchId} AND a.action_type=${AuditActionType.Updated}
        AND a.action_user_id IS NOT NULL AND a.changes ? 'excluded_plays'
        AND play."auditId" IS NOT NULL`);
    for (const { osu_id, player_id } of releases.rows) {
      if (player_id === null) releasedGames.add(Number(osu_id));
      else releasedScores.add(`${osu_id}/${player_id}`);
    }
  }
  const knownGames = new Map(games.rows.map((g) => [Number(g.osu_id), g]));
  const targets = new Map(games.rows.map((g) => [g.id, g]));
  const knownScores = new Map(
    scores.rows.map((s) => [`${s.game_id}/${s.player_id}`, Number(s.osu_id)])
  );
  const removedScores = new Set<string>();
  const redirects = new Map<number, Game | null>();
  for (const row of removed.rows) {
    if (row.player_id != null)
      removedScores.add(`${row.osu_id}/${row.player_id}`);
    else {
      const target =
        row.destination_game_id == null
          ? null
          : targets.get(row.destination_game_id);
      if (target === undefined || knownGames.has(Number(row.osu_id)))
        throw new Error('Conflicting game destinations');
      redirects.set(Number(row.osu_id), target);
    }
  }
  const pendingGames = new Set(snapshot?.pending?.games);
  const pendingScores = new Map(
    (snapshot?.pending?.scores ?? []).map((s) => [
      `${s.osuGameId}/${s.playerId}`,
      s,
    ])
  );
  const seen = new Set<string>();
  const addedScores: { gameId: number; playerId: number; osuGameId: number }[] =
    [];
  await tx.execute(sql`SELECT set_config('otr.refetch','on',true),
    set_config('otr.first_comparison',${comparing ? 'on' : 'off'},true)`);
  return {
    comparing,
    status: match.rows[0].verification_status,
    ruleset: match.rows[0].ruleset,
    canHold(osuId: number) {
      return (
        !redirects.has(osuId) &&
        !pendingGames.has(osuId) &&
        (!comparing || knownGames.has(osuId))
      );
    },
    // A removed game has no target. A merged child contributes scores only.
    route(osuId: number) {
      if (redirects.has(osuId)) return redirects.get(osuId);
      if (comparing && !knownGames.has(osuId) && !releasedGames.has(osuId))
        pendingGames.add(osuId);
      return pendingGames.has(osuId) ? null : undefined;
    },
    skipScore(osuGameId: number, gameId: number, playerId: number) {
      const source = `${osuGameId}/${playerId}`;
      const destination = `${gameId}/${playerId}`;

      const owner = knownScores.get(destination);
      if (removedScores.has(source) || historicalMoves.has(destination))
        return true;
      if (
        comparing &&
        owner === undefined &&
        !releasedGames.has(osuGameId) &&
        !releasedScores.has(source)
      )
        pendingScores.set(source, { osuGameId, playerId });
      if (pendingScores.has(source)) return true;
      if ((owner !== undefined && owner !== osuGameId) || seen.has(destination))
        throw new Error(
          'Conflicting score sources for a player in a merged game'
        );
      if (owner === undefined && targets.has(gameId))
        addedScores.push({ gameId, playerId, osuGameId });
      seen.add(destination);
      return false;
    },
    async finish() {
      // A newly reported score in a merged play has a creation audit
      // instead of a move. Preserve its source for the next fetch.
      for (const { gameId, playerId, osuGameId } of addedScores) {
        if (!redirects.has(osuGameId)) continue;
        const inserted =
          await tx.execute(sql`INSERT INTO moved_scores(score_id,osu_game_id,audit_id)
          SELECT s.id,${osuGameId},a.id FROM game_scores s JOIN game_score_audits a ON a.reference_id=s.id
          WHERE s.game_id=${gameId} AND s.player_id=${playerId} AND a.action_type=0`);
        if (inserted.rowCount !== 1)
          throw new Error('Missing merged score creation audit');
      }
      await tx.execute(
        sql`SELECT set_config('otr.refetch','off',true),set_config('otr.first_comparison','off',true)`
      );
      if (addedScores.length)
        await restoreConvertedTeams(tx, matchId, addedScores);
      if (comparing)
        await tx
          .update(legacyRefetches)
          .set({
            pending: {
              games: [...pendingGames],
              scores: [...pendingScores.values()],
            },
          })
          .where(eq(legacyRefetches.matchId, matchId));
    },
  };
}

export type Refetch = Awaited<ReturnType<typeof prepareRefetch>>;

/**
 * A removed score loses its source link when it is deleted. Only a release
 * for this exact play can supply its previous side. Reuse the conversion
 * writer so the replacement score also keeps its native value on refetch.
 */
async function restoreConvertedTeams(
  tx: Transaction,
  matchId: number,
  addedScores: { gameId: number; playerId: number; osuGameId: number }[]
) {
  await tx.execute(sql`SELECT set_config('otr.converting_duels','on',true)`);
  await tx.execute(sql`
    WITH restored AS (
      SELECT DISTINCT ON (s.id) s.id, (deletion.changes #>> '{team,originalValue}')::integer AS team
      FROM match_audits release
      CROSS JOIN LATERAL jsonb_to_recordset(release.changes #> '{excluded_plays,originalValue}')
        AS play("osuGameId" bigint,"playerId" integer,"auditId" integer)
      JOIN game_score_audits deletion ON deletion.id=play."auditId"
      JOIN jsonb_to_recordset(${JSON.stringify(addedScores)}::jsonb)
        AS added("gameId" integer,"playerId" integer,"osuGameId" bigint)
        ON added."playerId"=play."playerId" AND added."osuGameId"=play."osuGameId"
      JOIN games g ON g.id=added."gameId" AND g.match_id=${matchId}
      JOIN game_sources src ON src.object_id=g.id AND src.field='team_type'
      JOIN game_audits mode ON mode.id=src.audit_id
      JOIN game_scores s ON s.game_id=g.id AND s.player_id=play."playerId"
      WHERE release.reference_id=${matchId} AND release.action_type=${AuditActionType.Updated}
        AND release.changes ? 'excluded_plays'
        AND deletion.action_type=${AuditActionType.Deleted}
        AND (deletion.changes #>> '{game_id,originalValue}')::integer=g.id
        AND (deletion.changes #>> '{player_id,originalValue}')::integer=s.player_id
        AND g.team_type=${TeamType.TeamVs} AND s.team=${Team.NoTeam}
        AND (mode.changes #>> '{team_type,newSource,value}')::integer=${TeamType.HeadToHead}
      ORDER BY s.id, release.id DESC
    )
    UPDATE game_scores s SET team=restored.team FROM restored
    WHERE s.id=restored.id AND restored.team IN (${Team.Blue},${Team.Red})
  `);
  await tx.execute(sql`SELECT set_config('otr.converting_duels','off',true)`);
}
