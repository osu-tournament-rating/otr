import { desc, eq } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import type { RatingAdjustment } from '@/lib/orpc/schema/match';
import {
  RatingAdjustmentType,
  Ruleset,
  Team,
  VerificationStatus,
} from '@otr/core/osu';
import type { DatabaseClient } from '@/lib/db';

import { deriveVerifiedWinRecord } from '../shared/winRecord';

// The weekly rating run can leave stale stats and rosters after a rejection.
// Both reveal the outcome, so they follow the same rule as the win record.
export async function getMatchResults(
  db: DatabaseClient,
  matchId: number,
  verificationStatus: number
) {
  if (verificationStatus !== VerificationStatus.Verified) {
    return { playerMatchStats: [], rosters: [], winRecord: null };
  }
  const [stats, rosterRows] = await Promise.all([
    db
      .select({
        id: schema.playerMatchStats.id,
        playerId: schema.playerMatchStats.playerId,
        matchId: schema.playerMatchStats.matchId,
        won: schema.playerMatchStats.won,
        gamesWon: schema.playerMatchStats.gamesWon,
        gamesLost: schema.playerMatchStats.gamesLost,
        gamesPlayed: schema.playerMatchStats.gamesPlayed,
        averageScore: schema.playerMatchStats.averageScore,
        averageAccuracy: schema.playerMatchStats.averageAccuracy,
        averageMisses: schema.playerMatchStats.averageMisses,
        averagePlacement: schema.playerMatchStats.averagePlacement,
        matchCost: schema.playerMatchStats.matchCost,
        teammateIds: schema.playerMatchStats.teammateIds,
        opponentIds: schema.playerMatchStats.opponentIds,
      })
      .from(schema.playerMatchStats)
      .where(eq(schema.playerMatchStats.matchId, matchId)),
    db
      .select({
        id: schema.matchRosters.id,
        roster: schema.matchRosters.roster,
        team: schema.matchRosters.team,
        score: schema.matchRosters.score,
      })
      .from(schema.matchRosters)
      .where(eq(schema.matchRosters.matchId, matchId)),
  ]);
  const playerMatchStats = stats.map((stat) => ({
    ...stat,
    teammateIds: stat.teammateIds ?? [],
    opponentIds: stat.opponentIds ?? [],
  }));
  const rosters = rosterRows.map((roster) => ({
    ...roster,
    roster: roster.roster ?? [],
    team: roster.team as Team,
  }));
  return {
    playerMatchStats,
    rosters,
    winRecord: deriveVerifiedWinRecord(matchId, verificationStatus, rosters),
  };
}

export async function getRatingAdjustments(
  db: DatabaseClient,
  matchId: number
) {
  const rows = await db
    .select({
      id: schema.ratingAdjustments.id,
      adjustmentType: schema.ratingAdjustments.adjustmentType,
      ruleset: schema.ratingAdjustments.ruleset,
      timestamp: schema.ratingAdjustments.timestamp,
      ratingBefore: schema.ratingAdjustments.ratingBefore,
      ratingAfter: schema.ratingAdjustments.ratingAfter,
      volatilityBefore: schema.ratingAdjustments.volatilityBefore,
      volatilityAfter: schema.ratingAdjustments.volatilityAfter,
      playerRatingId: schema.ratingAdjustments.playerRatingId,
      playerId: schema.ratingAdjustments.playerId,
      matchId: schema.ratingAdjustments.matchId,
    })
    .from(schema.ratingAdjustments)
    .where(eq(schema.ratingAdjustments.matchId, matchId))
    .orderBy(desc(schema.ratingAdjustments.timestamp));

  return rows.map<RatingAdjustment>((row) => ({
    ...row,
    adjustmentType: row.adjustmentType as RatingAdjustmentType,
    ruleset: row.ruleset as Ruleset,
    ratingDelta: row.ratingAfter - row.ratingBefore,
    volatilityDelta: row.volatilityAfter - row.volatilityBefore,
  }));
}
