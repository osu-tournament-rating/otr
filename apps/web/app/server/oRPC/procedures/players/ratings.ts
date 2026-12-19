import { and, asc, eq, sql } from 'drizzle-orm';

import type { DatabaseClient } from '@/lib/db';
import { isActiveSql, lastMatchTimeSql } from '@otr/core/db/player-activity';
import * as schema from '@otr/core/db/schema';
import type { PlayerRatingAdjustment } from '@/lib/orpc/schema/playerStats';
import { RatingAdjustmentType, Ruleset } from '@otr/core/osu';

import { dateFilters, type DateBounds } from './dates';
import { toNumber } from './aggregates';

type RatingAdjustmentSummary = Pick<
  typeof schema.ratingAdjustments.$inferSelect,
  | 'playerId'
  | 'adjustmentType'
  | 'timestamp'
  | 'ratingBefore'
  | 'ratingAfter'
  | 'volatilityBefore'
  | 'volatilityAfter'
  | 'matchId'
>;

const ratingAdjustmentSummaryColumns = {
  playerId: schema.ratingAdjustments.playerId,
  adjustmentType: schema.ratingAdjustments.adjustmentType,
  timestamp: schema.ratingAdjustments.timestamp,
  ratingBefore: schema.ratingAdjustments.ratingBefore,
  ratingAfter: schema.ratingAdjustments.ratingAfter,
  volatilityBefore: schema.ratingAdjustments.volatilityBefore,
  volatilityAfter: schema.ratingAdjustments.volatilityAfter,
  matchId: schema.ratingAdjustments.matchId,
} as const;

export async function getPlayerRatingHistory(
  db: DatabaseClient,
  playerId: number,
  resolvedRuleset: Ruleset,
  bounds: DateBounds
) {
  const ratingRow = await db.query.playerRatings.findFirst({
    where: (playerRatings, { and, eq }) =>
      and(
        eq(playerRatings.playerId, playerId),
        eq(playerRatings.ruleset, resolvedRuleset)
      ),
  });

  // Today's activity, whatever dates the stats cover.
  const [activity] = ratingRow
    ? await db
        .execute<{
          lastMatchTime: string | null;
          active: boolean;
        }>(
          sql`select ${lastMatchTimeSql(ratingRow.id)} as "lastMatchTime", ${isActiveSql(ratingRow.id)} as "active"`
        )
        .then((result) => result.rows)
    : [];

  const adjustmentFilters = [
    eq(schema.ratingAdjustments.playerId, playerId),
    eq(schema.ratingAdjustments.ruleset, resolvedRuleset),
    ...dateFilters(schema.ratingAdjustments.timestamp, bounds),
  ];

  const adjustmentRows = await db
    .select({
      ...ratingAdjustmentSummaryColumns,
      matchName: schema.matches.name,
      tournamentId: schema.matches.tournamentId,
      gamesWon: schema.playerMatchStats.gamesWon,
      gamesLost: schema.playerMatchStats.gamesLost,
      matchWon: schema.playerMatchStats.won,
    })
    .from(schema.ratingAdjustments)
    .leftJoin(
      schema.matches,
      eq(schema.matches.id, schema.ratingAdjustments.matchId)
    )
    .leftJoin(
      schema.playerMatchStats,
      and(
        eq(schema.playerMatchStats.matchId, schema.ratingAdjustments.matchId),
        eq(schema.playerMatchStats.playerId, schema.ratingAdjustments.playerId)
      )
    )
    .where(and(...adjustmentFilters))
    .orderBy(asc(schema.ratingAdjustments.timestamp));

  const adjustments = mapRatingAdjustments(adjustmentRows);

  // Provisional describes the current rating, so it counts every change, not only those in the range
  const totalAdjustmentCount =
    ratingRow && (bounds.start || bounds.end)
      ? await db
          .select({ count: sql<number>`COUNT(*)` })
          .from(schema.ratingAdjustments)
          .where(
            and(
              eq(schema.ratingAdjustments.playerId, playerId),
              eq(schema.ratingAdjustments.ruleset, resolvedRuleset)
            )
          )
          .then(([row]) => toNumber(row?.count))
      : adjustments.length;

  return { ratingRow, activity, adjustments, totalAdjustmentCount };
}

const mapRatingAdjustments = (
  rows: Array<
    RatingAdjustmentSummary & {
      matchName: string | null;
      tournamentId: number | null;
      gamesWon: number | null;
      gamesLost: number | null;
      matchWon: boolean | null;
    }
  >
): PlayerRatingAdjustment[] =>
  rows.map((row) => ({
    playerId: row.playerId,
    adjustmentType: row.adjustmentType as RatingAdjustmentType,
    timestamp: row.timestamp,
    ratingBefore: row.ratingBefore,
    ratingAfter: row.ratingAfter,
    volatilityBefore: row.volatilityBefore,
    volatilityAfter: row.volatilityAfter,
    matchId: row.matchId,
    ratingDelta: row.ratingAfter - row.ratingBefore,
    volatilityDelta: row.volatilityAfter - row.volatilityBefore,
    match:
      row.matchId && row.matchName
        ? {
            id: row.matchId,
            name: row.matchName,
            tournamentId: row.tournamentId ?? null,
          }
        : null,
    gamesWon: row.gamesWon,
    gamesLost: row.gamesLost,
    matchWon: row.matchWon,
  }));
