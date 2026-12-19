import { eq } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { Ruleset } from '@otr/core/osu';
import type { DatabaseClient } from '@/lib/db';
import { getRelatedBeatmapDifficulties } from '@/lib/orpc/queries/relatedBeatmapDifficulties';
import type { BeatmapWithDetails } from '@/lib/orpc/schema/beatmapStats';

import { defaultRulesetSql } from '../../shared/defaultRuleset';

const playerCompactColumns = {
  id: schema.players.id,
  osuId: schema.players.osuId,
  username: schema.players.username,
  country: schema.players.country,
  defaultRuleset: defaultRulesetSql(schema.players.id),
} as const;

export async function getBeatmapMetadata(
  db: DatabaseClient,
  beatmapId: number
) {
  const [[row], creators] = await Promise.all([
    db
      .select({
        beatmap: {
          id: schema.beatmaps.id,
          osuId: schema.beatmaps.osuId,
          ruleset: schema.beatmaps.ruleset,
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
          beatmapsetId: schema.beatmaps.beatmapsetId,
          dataFetchStatus: schema.beatmaps.dataFetchStatus,
          manualOverride: schema.beatmaps.manualOverride,
          titleOverride: schema.beatmaps.titleOverride,
          artistOverride: schema.beatmaps.artistOverride,
          setOwnerIdOverride: schema.beatmaps.setOwnerIdOverride,
        },
        beatmapsetOsuId: schema.beatmapsets.osuId,
        artist: schema.beatmapsets.artist,
        title: schema.beatmapsets.title,
        creatorId: schema.beatmapsets.creatorId,
        creatorOsuId: schema.players.osuId,
        creatorUsername: schema.players.username,
        creatorCountry: schema.players.country,
        creatorDefaultRuleset: defaultRulesetSql(schema.players.id),
      })
      .from(schema.beatmaps)
      .leftJoin(
        schema.beatmapsets,
        eq(schema.beatmaps.beatmapsetId, schema.beatmapsets.id)
      )
      .leftJoin(
        schema.players,
        eq(schema.beatmapsets.creatorId, schema.players.id)
      )
      .where(eq(schema.beatmaps.id, beatmapId))
      .limit(1),
    db
      .select(playerCompactColumns)
      .from(schema.joinBeatmapCreators)
      .innerJoin(
        schema.players,
        eq(schema.joinBeatmapCreators.creatorsId, schema.players.id)
      )
      .where(eq(schema.joinBeatmapCreators.createdBeatmapsId, beatmapId)),
  ]);

  const { beatmap } = row;
  const relatedDifficulties = await getRelatedBeatmapDifficulties(
    db,
    beatmap.beatmapsetId
  );
  const [setOwnerOverride] = beatmap.setOwnerIdOverride
    ? await db
        .select(playerCompactColumns)
        .from(schema.players)
        .where(eq(schema.players.id, beatmap.setOwnerIdOverride))
        .limit(1)
    : [];

  const details: BeatmapWithDetails = {
    ...beatmap,
    ruleset: beatmap.ruleset as Ruleset,
    beatmapset: row.beatmapsetOsuId
      ? {
          id: beatmap.beatmapsetId!,
          osuId: row.beatmapsetOsuId,
          artist: row.artist ?? 'Unknown',
          title: row.title ?? 'Unknown',
          creatorId: row.creatorId,
          rankedStatus: beatmap.rankedStatus,
          rankedDate: null,
          submittedDate: null,
          creator:
            row.creatorId && row.creatorOsuId
              ? {
                  id: row.creatorId,
                  osuId: row.creatorOsuId,
                  username: row.creatorUsername ?? 'Unknown',
                  country: row.creatorCountry ?? '',
                  defaultRuleset: (row.creatorDefaultRuleset ??
                    Ruleset.Osu) as Ruleset,
                }
              : null,
        }
      : null,
    creators,
    setOwnerOverride: setOwnerOverride ?? null,
  };
  return { beatmap: details, relatedDifficulties };
}
