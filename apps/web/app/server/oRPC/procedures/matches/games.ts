import { asc, eq } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { deriveGameIsFreeMod } from '@/lib/utils/mods';
import type { DatabaseClient } from '@/lib/db';

import { gameReviewerUsernameSql } from '../shared/verificationDetails';
import { fetchAdminNotesByReference } from '../shared/adminNotes';
import {
  beatmapColumns,
  beatmapsetColumns,
  playerColumns,
  getBeatmapCreators,
} from '../shared/beatmapDetails';
import { getMatchScores } from './scores';

export async function getMatchGameRows(db: DatabaseClient, matchId: number) {
  const gameRows = await db
    .select({
      id: schema.games.id,
      osuId: schema.games.osuId,
      matchId: schema.games.matchId,
      beatmapId: schema.games.beatmapId,
      ruleset: schema.games.ruleset,
      scoringType: schema.games.scoringType,
      teamType: schema.games.teamType,
      mods: schema.games.mods,
      lazerMods: schema.games.lazerMods,
      startTime: schema.games.startTime,
      endTime: schema.games.endTime,
      verificationStatus: schema.games.verificationStatus,
      rejectionReason: schema.games.rejectionReason,
      warningFlags: schema.games.warningFlags,
      verifiedByUsername: gameReviewerUsernameSql(schema.games),

      beatmap: beatmapColumns,
      beatmapset: beatmapsetColumns,
      creator: playerColumns,
    })
    .from(schema.games)
    .leftJoin(schema.beatmaps, eq(schema.beatmaps.id, schema.games.beatmapId))
    .leftJoin(
      schema.beatmapsets,
      eq(schema.beatmapsets.id, schema.beatmaps.beatmapsetId)
    )
    .leftJoin(
      schema.players,
      eq(schema.players.id, schema.beatmapsets.creatorId)
    )
    .where(eq(schema.games.matchId, matchId))
    .orderBy(asc(schema.games.startTime), asc(schema.games.id));

  const gameIds = gameRows.map((row) => row.id);
  const beatmapIds = [
    ...new Set(
      gameRows.flatMap((row) => (row.beatmap ? [row.beatmap.id] : []))
    ),
  ];
  const creators = await getBeatmapCreators(db, beatmapIds, 'match');
  return { gameRows, gameIds, creators };
}

export async function getMatchGames(
  db: DatabaseClient,
  { gameRows, gameIds, creators }: Awaited<ReturnType<typeof getMatchGameRows>>
) {
  const [gameNotes, { scoresByGameId, playerIds }] = await Promise.all([
    fetchAdminNotesByReference(db, schema.gameAdminNotes, gameIds),
    getMatchScores(db, gameIds),
  ]);

  const games = gameRows.map(({ beatmap, beatmapset, creator, ...game }) => {
    const scores = scoresByGameId.get(game.id) ?? [];
    return {
      ...game,
      isFreeMod: deriveGameIsFreeMod(game.mods, scores),
      beatmap: beatmap
        ? {
            ...beatmap,
            beatmapset: beatmapset
              ? {
                  ...beatmapset,
                  creator: creator ? { ...creator, userId: null } : null,
                }
              : null,
            creators: creators.get(beatmap.id) ?? [],
          }
        : null,
      adminNotes: gameNotes.get(game.id) ?? [],
      scores,
    };
  });
  return { games, playerIds };
}
