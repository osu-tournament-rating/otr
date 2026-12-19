import { eq, inArray } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import type { DatabaseClient } from '@/lib/db';
import type { Player } from '@/lib/orpc/schema/player';

import { defaultRulesetSql } from './defaultRuleset';

export const beatmapColumns = {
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
};

export const beatmapsetColumns = {
  id: schema.beatmapsets.id,
  osuId: schema.beatmapsets.osuId,
  title: schema.beatmapsets.title,
  artist: schema.beatmapsets.artist,
  rankedStatus: schema.beatmapsets.rankedStatus,
  rankedDate: schema.beatmapsets.rankedDate,
  submittedDate: schema.beatmapsets.submittedDate,
  creatorId: schema.beatmapsets.creatorId,
};

export const playerColumns = {
  id: schema.players.id,
  osuId: schema.players.osuId,
  username: schema.players.username,
  country: schema.players.country,
  defaultRuleset: defaultRulesetSql(schema.players.id),
};

// Match details include each creator's o!TR user ID. Tournament pools omit it.
export async function getBeatmapCreators(
  db: DatabaseClient,
  beatmapIds: number[],
  source: 'match' | 'tournament'
) {
  const byBeatmap = new Map<number, Player[]>();
  if (!beatmapIds.length) return byBeatmap;

  const query = db
    .select({
      beatmapId: schema.joinBeatmapCreators.createdBeatmapsId,
      ...playerColumns,
      ...(source === 'match' ? { userId: schema.users.id } : {}),
    })
    .from(schema.joinBeatmapCreators)
    .innerJoin(
      schema.players,
      eq(schema.players.id, schema.joinBeatmapCreators.creatorsId)
    )
    .where(inArray(schema.joinBeatmapCreators.createdBeatmapsId, beatmapIds));

  const rows =
    source === 'match'
      ? await query.leftJoin(
          schema.users,
          eq(schema.users.playerId, schema.players.id)
        )
      : await query;
  for (const { beatmapId, ...creator } of rows) {
    const creators = byBeatmap.get(beatmapId) ?? [];
    creators.push(creator);
    byBeatmap.set(beatmapId, creators);
  }
  return byBeatmap;
}
