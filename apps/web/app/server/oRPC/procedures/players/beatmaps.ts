import { and, desc, eq, inArray, sql } from 'drizzle-orm';

import type { DatabaseClient } from '@/lib/db';
import * as schema from '@otr/core/db/schema';
import {
  PlayerBeatmapsResponseSchema,
  type PlayerBeatmapsRequest,
} from '@/lib/orpc/schema/playerBeatmaps';
import { type Ruleset, VerificationStatus } from '@otr/core/osu';

export async function listPlayerBeatmaps(
  db: DatabaseClient,
  playerId: number,
  input: PlayerBeatmapsRequest
) {
  const DEFAULT_LIMIT = 25;
  const MAX_LIMIT = 50;
  const limit = Math.min(input.limit ?? DEFAULT_LIMIT, MAX_LIMIT);
  const offset = input.offset ?? 0;

  const totalCountRow = await db
    .select({
      count: sql<number>`COUNT(DISTINCT ${schema.joinPooledBeatmaps.pooledBeatmapsId})`,
    })
    .from(schema.joinBeatmapCreators)
    .innerJoin(
      schema.joinPooledBeatmaps,
      eq(
        schema.joinBeatmapCreators.createdBeatmapsId,
        schema.joinPooledBeatmaps.pooledBeatmapsId
      )
    )
    .innerJoin(
      schema.beatmaps,
      eq(schema.beatmaps.id, schema.joinBeatmapCreators.createdBeatmapsId)
    )
    .innerJoin(
      schema.tournaments,
      eq(schema.tournaments.id, schema.joinPooledBeatmaps.tournamentsPooledInId)
    )
    .where(creatorFilter(playerId, input.ruleset));

  const totalCount = Number(totalCountRow[0]?.count ?? 0);

  if (offset >= totalCount) {
    return PlayerBeatmapsResponseSchema.parse({
      totalCount,
      beatmaps: [],
    });
  }

  const tournamentCountExpr = sql<number>`(
  SELECT COUNT(DISTINCT jpb.tournaments_pooled_in_id)
  FROM join_pooled_beatmaps jpb
  INNER JOIN tournaments t ON t.id = jpb.tournaments_pooled_in_id
  WHERE jpb.pooled_beatmaps_id = ${schema.beatmaps.id}
    ${input.ruleset != null ? sql`AND t.ruleset = ${input.ruleset}` : sql``}
)`;
  const gameCountExpr = sql<number>`(
  SELECT COUNT(g.id)
  FROM games g
  INNER JOIN matches m ON m.id = g.match_id
  INNER JOIN tournaments t ON t.id = m.tournament_id
  WHERE g.beatmap_id = ${schema.beatmaps.id}
    AND t.verification_status = ${VerificationStatus.Verified}
    AND m.verification_status = ${VerificationStatus.Verified}
    AND g.verification_status = ${VerificationStatus.Verified}
    ${input.ruleset != null ? sql`AND t.ruleset = ${input.ruleset}` : sql``}
)`;

  const beatmapOrderingRows = await db
    .select({
      beatmapId: schema.beatmaps.id,
      osuId: schema.beatmaps.osuId,
      tournamentCount: tournamentCountExpr,
      gameCount: gameCountExpr,
    })
    .from(schema.beatmaps)
    .innerJoin(
      schema.joinBeatmapCreators,
      eq(schema.beatmaps.id, schema.joinBeatmapCreators.createdBeatmapsId)
    )
    .innerJoin(
      schema.joinPooledBeatmaps,
      eq(schema.beatmaps.id, schema.joinPooledBeatmaps.pooledBeatmapsId)
    )
    .innerJoin(
      schema.tournaments,
      eq(schema.tournaments.id, schema.joinPooledBeatmaps.tournamentsPooledInId)
    )
    .where(creatorFilter(playerId, input.ruleset))
    .groupBy(schema.beatmaps.id, schema.beatmaps.osuId)
    .orderBy(
      desc(tournamentCountExpr),
      desc(gameCountExpr),
      desc(schema.beatmaps.osuId)
    )
    .limit(limit)
    .offset(offset);

  const beatmapIds = beatmapOrderingRows.map((row) => row.beatmapId);

  if (!beatmapIds.length) {
    return PlayerBeatmapsResponseSchema.parse({
      totalCount,
      beatmaps: [],
    });
  }

  const beatmapRows = await getBeatmapRows(db, beatmapIds);
  const beatmapRowsById = new Map(beatmapRows.map((row) => [row.id, row]));

  const beatmaps = beatmapOrderingRows.flatMap((orderingRow) => {
    const beatmap = beatmapRowsById.get(orderingRow.beatmapId);

    // Beatmaps without a beatmapset are dropped by the inner join above.
    if (!beatmap) {
      return [];
    }

    return [
      {
        ...beatmap,
        // max_combo is nullable in the database.
        maxCombo: beatmap.maxCombo ?? 0,
        tournamentCount: Number(orderingRow.tournamentCount),
        gameCount: Number(orderingRow.gameCount),
      },
    ];
  });

  return PlayerBeatmapsResponseSchema.parse({
    totalCount,
    beatmaps,
  });
}

// Mania variants share a beatmap ruleset. Both the count and page must
// filter by the tournament ruleset instead.
function creatorFilter(playerId: number, ruleset?: Ruleset) {
  return and(
    eq(schema.joinBeatmapCreators.creatorsId, playerId),
    ruleset != null ? eq(schema.tournaments.ruleset, ruleset) : undefined
  );
}

function getBeatmapRows(db: DatabaseClient, beatmapIds: number[]) {
  return db
    .select({
      id: schema.beatmaps.id,
      osuId: schema.beatmaps.osuId,
      rankedStatus: schema.beatmaps.rankedStatus,
      diffName: schema.beatmaps.diffName,
      totalLength: schema.beatmaps.totalLength,
      drainLength: schema.beatmaps.drainLength,
      bpm: schema.beatmaps.bpm,
      countCircle: schema.beatmaps.countCircle,
      countSlider: schema.beatmaps.countSlider,
      countSpinner: schema.beatmaps.countSpinner,
      cs: schema.beatmaps.cs,
      hp: schema.beatmaps.hp,
      od: schema.beatmaps.od,
      ar: schema.beatmaps.ar,
      sr: schema.beatmaps.sr,
      maxCombo: schema.beatmaps.maxCombo,
      beatmapsetId: schema.beatmapsets.osuId,
      ruleset: schema.beatmaps.ruleset,
      artist: schema.beatmapsets.artist,
      title: schema.beatmapsets.title,
    })
    .from(schema.beatmaps)
    .innerJoin(
      schema.beatmapsets,
      eq(schema.beatmaps.beatmapsetId, schema.beatmapsets.id)
    )
    .where(inArray(schema.beatmaps.id, beatmapIds));
}
