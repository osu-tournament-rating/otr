import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import type { DatabaseClient } from '@/lib/db';
import {
  calculateBeatmapListModDistribution,
  filterBeatmapModDistribution,
} from '@/lib/utils/mods';
import { Ruleset } from '@otr/core/osu';

import {
  beatmapColumns,
  beatmapsetColumns,
  playerColumns,
  getBeatmapCreators,
} from '../shared/beatmapDetails';

async function getPoolMods(
  db: DatabaseClient,
  tournamentId: number,
  beatmapIds: number[]
) {
  // Counts every score the tournament has, verified or not.
  const pooledModRows = beatmapIds.length
    ? await db
        .select({
          beatmapId: schema.games.beatmapId,
          mods: schema.gameScores.mods,
          scoreCount: sql<number>`COUNT(*)`,
        })
        .from(schema.gameScores)
        .innerJoin(schema.games, eq(schema.games.id, schema.gameScores.gameId))
        .innerJoin(schema.matches, eq(schema.matches.id, schema.games.matchId))
        .where(
          and(
            eq(schema.matches.tournamentId, tournamentId),
            inArray(schema.games.beatmapId, beatmapIds)
          )
        )
        .groupBy(schema.games.beatmapId, schema.gameScores.mods)
    : [];

  return Map.groupBy(
    pooledModRows.map((row) => ({
      ...row,
      scoreCount: Number(row.scoreCount),
    })),
    (row) => row.beatmapId
  );
}

async function getPoolAttributes(
  db: DatabaseClient,
  beatmapIds: number[],
  ruleset: number
) {
  // Attributes are osu! standard values, so a convert pooled in another
  // ruleset's tournament gets none.
  const beatmapAttributeRows =
    beatmapIds.length && ruleset === Ruleset.Osu
      ? await db
          .select({
            beatmapId: schema.beatmapAttributes.beatmapId,
            id: schema.beatmapAttributes.id,
            mods: schema.beatmapAttributes.mods,
            sr: schema.beatmapAttributes.sr,
            ar: schema.beatmapAttributes.ar,
            cs: schema.beatmapAttributes.cs,
            od: schema.beatmapAttributes.od,
            hp: schema.beatmapAttributes.hp,
            created: schema.beatmapAttributes.created,
          })
          .from(schema.beatmapAttributes)
          .where(inArray(schema.beatmapAttributes.beatmapId, beatmapIds))
          .orderBy(asc(schema.beatmapAttributes.mods))
      : [];

  const attributesByBeatmapId = new Map<
    number,
    Omit<(typeof beatmapAttributeRows)[number], 'beatmapId'>[]
  >();

  for (const { beatmapId, ...attribute } of beatmapAttributeRows) {
    const rows = attributesByBeatmapId.get(beatmapId) ?? [];
    rows.push(attribute);
    attributesByBeatmapId.set(beatmapId, rows);
  }

  return attributesByBeatmapId;
}

export async function getTournamentPool(
  db: DatabaseClient,
  tournamentId: number,
  ruleset: number
) {
  const rows = await db
    .select({
      beatmap: beatmapColumns,
      beatmapset: beatmapsetColumns,
      creator: playerColumns,
    })
    .from(schema.joinPooledBeatmaps)
    .innerJoin(
      schema.beatmaps,
      eq(schema.beatmaps.id, schema.joinPooledBeatmaps.pooledBeatmapsId)
    )
    .leftJoin(
      schema.beatmapsets,
      eq(schema.beatmapsets.id, schema.beatmaps.beatmapsetId)
    )
    .leftJoin(
      schema.players,
      eq(schema.players.id, schema.beatmapsets.creatorId)
    )
    .where(eq(schema.joinPooledBeatmaps.tournamentsPooledInId, tournamentId));
  const beatmapIds = rows.map((row) => row.beatmap.id);
  const [mods, attributes, creators] = await Promise.all([
    getPoolMods(db, tournamentId, beatmapIds),
    getPoolAttributes(db, beatmapIds, ruleset),
    getBeatmapCreators(db, beatmapIds, 'tournament'),
  ]);
  return rows.map(({ beatmap, beatmapset, creator }) => ({
    ...beatmap,
    beatmapset: beatmapset ? { ...beatmapset, creator } : null,
    attributes: attributes.get(beatmap.id) ?? [],
    creators: creators.get(beatmap.id) ?? [],
    topMods: filterBeatmapModDistribution(
      calculateBeatmapListModDistribution(mods.get(beatmap.id) ?? [])
    ).map(({ label, mods, percentage }) => ({
      mod: label,
      mods,
      percentage,
    })),
  }));
}
