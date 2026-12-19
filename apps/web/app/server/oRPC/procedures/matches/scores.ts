import { asc, desc, inArray } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { GameScoreSchema, type GameScore } from '@/lib/orpc/schema/match';
import type { DatabaseClient } from '@/lib/db';

import { scoreReviewerUsernameSql } from '../shared/verificationDetails';
import { fetchAdminNotesByReference } from '../shared/adminNotes';

export async function getMatchScores(db: DatabaseClient, gameIds: number[]) {
  if (!gameIds.length) return groupMatchScores<GameScore>([]);

  const scoreRows = await db
    .select({
      id: schema.gameScores.id,
      playerId: schema.gameScores.playerId,
      gameId: schema.gameScores.gameId,
      rawScore: schema.gameScores.rawScore,
      adjustedScore: schema.gameScores.adjustedScore,
      scoreOverride: schema.gameScores.scoreOverride,
      score: schema.gameScores.score,
      placement: schema.gameScores.placement,
      maxCombo: schema.gameScores.maxCombo,
      accuracy: schema.gameScores.accuracy,
      pp: schema.gameScores.pp,
      statGreat: schema.gameScores.statGreat,
      statOk: schema.gameScores.statOk,
      statMeh: schema.gameScores.statMeh,
      statMiss: schema.gameScores.statMiss,
      statGood: schema.gameScores.statGood,
      statPerfect: schema.gameScores.statPerfect,
      statComboBreak: schema.gameScores.statComboBreak,
      statSliderTailHit: schema.gameScores.statSliderTailHit,
      statLargeTickHit: schema.gameScores.statLargeTickHit,
      statLargeTickMiss: schema.gameScores.statLargeTickMiss,
      statSmallTickHit: schema.gameScores.statSmallTickHit,
      statSmallTickMiss: schema.gameScores.statSmallTickMiss,
      statLargeBonus: schema.gameScores.statLargeBonus,
      statSmallBonus: schema.gameScores.statSmallBonus,
      statIgnoreHit: schema.gameScores.statIgnoreHit,
      statIgnoreMiss: schema.gameScores.statIgnoreMiss,
      statLegacyComboIncrease: schema.gameScores.statLegacyComboIncrease,
      pass: schema.gameScores.pass,
      isPerfectCombo: schema.gameScores.isPerfectCombo,
      legacyPerfect: schema.gameScores.legacyPerfect,
      grade: schema.gameScores.grade,
      mods: schema.gameScores.mods,
      lazerMods: schema.gameScores.lazerMods,
      legacyTotalScore: schema.gameScores.legacyTotalScore,
      team: schema.gameScores.team,
      ruleset: schema.gameScores.ruleset,
      verificationStatus: schema.gameScores.verificationStatus,
      rejectionReason: schema.gameScores.rejectionReason,
      verifiedByUsername: scoreReviewerUsernameSql(schema.gameScores),
      created: schema.gameScores.created,
      updated: schema.gameScores.updated,
    })
    .from(schema.gameScores)
    .where(inArray(schema.gameScores.gameId, gameIds))
    .orderBy(asc(schema.gameScores.placement), desc(schema.gameScores.score));
  const scoreIds = scoreRows.map((row) => row.id);

  const scoreAdminNotesByScoreId = await fetchAdminNotesByReference(
    db,
    schema.gameScoreAdminNotes,
    scoreIds
  );

  return groupMatchScores(
    scoreRows.map((row) =>
      GameScoreSchema.parse({
        ...row,
        adminNotes: scoreAdminNotesByScoreId.get(row.id) ?? [],
      })
    )
  );
}

export function groupMatchScores<
  T extends Pick<GameScore, 'gameId' | 'playerId'>,
>(rows: T[]) {
  const scoresByGameId = new Map<number, T[]>();
  const playerIds = new Set<number>();
  for (const row of rows) {
    playerIds.add(row.playerId);
    const scores = scoresByGameId.get(row.gameId) ?? [];
    scores.push(row);
    scoresByGameId.set(row.gameId, scores);
  }
  return { scoresByGameId, playerIds };
}
