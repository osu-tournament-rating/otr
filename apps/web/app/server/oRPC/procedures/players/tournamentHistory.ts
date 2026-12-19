import {
  and,
  desc,
  eq,
  exists,
  gte,
  ne,
  notExists,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';

import type { DatabaseClient } from '@/lib/db';
import * as schema from '@otr/core/db/schema';
import {
  PlayerTournamentHistoryItemSchema,
  PlayerTournamentListItemSchema,
  type PlayerTournamentHistoryItem,
  type PlayerTournamentListItem,
} from '@/lib/orpc/schema/tournament';
import { Ruleset, VerificationStatus } from '@otr/core/osu';

import {
  reviewerUsernameSql,
  tournamentPendingRatingSql,
} from '../shared/verificationDetails';
import {
  resolveDateBounds,
  dateFilters,
  type PlayerHistoryFilters,
} from './dates';

const tournamentListItemColumns = {
  id: schema.tournaments.id,
  created: schema.tournaments.created,
  name: schema.tournaments.name,
  abbreviation: schema.tournaments.abbreviation,
  forumUrl: schema.tournaments.forumUrl,
  rankRangeLowerBound: schema.tournaments.rankRangeLowerBound,
  ruleset: schema.tournaments.ruleset,
  lobbySize: schema.tournaments.lobbySize,
  startTime: schema.tournaments.startTime,
  endTime: schema.tournaments.endTime,
  verificationStatus: schema.tournaments.verificationStatus,
  rejectionReason: schema.tournaments.rejectionReason,
  isLazer: schema.tournaments.isLazer,
  verifiedByUsername: reviewerUsernameSql(schema.tournaments.verifiedByUserId),
  pendingRating: tournamentPendingRatingSql(schema.tournaments),
} as const;

/** A score on a pooled beatmap that counts as playing in a tournament (#539). */
export const UNVERIFIED_HISTORY_MIN_SCORE = 2000;

const buildPlayerTournamentFilters = ({
  ruleset,
}: PlayerHistoryFilters): SQL[] =>
  ruleset != null ? [eq(schema.tournaments.ruleset, ruleset)] : [];

/**
 * Matches that started within the date range, the same matches player stats
 * count. A tournament is in the range when the player played in it during
 * the range, whatever its own start and end dates.
 */
const buildPlayedInRangeFilters = ({
  dateMin,
  dateMax,
}: PlayerHistoryFilters): SQL[] => {
  return dateFilters(
    schema.matches.startTime,
    resolveDateBounds(dateMin, dateMax)
  );
};

/**
 * The tournaments a player has stats for, with their match record. With a
 * date range, only those they have a match in that started within it.
 */
export async function listPlayerStatsTournaments(
  db: DatabaseClient,
  playerId: number,
  filters: PlayerHistoryFilters
): Promise<PlayerTournamentListItem[]> {
  const playedInRange = buildPlayedInRangeFilters(filters);

  const rows = await db
    .select({
      ...tournamentListItemColumns,
      matchesWon: schema.playerTournamentStats.matchesWon,
      matchesLost: schema.playerTournamentStats.matchesLost,
    })
    .from(schema.playerTournamentStats)
    .innerJoin(
      schema.tournaments,
      eq(schema.playerTournamentStats.tournamentId, schema.tournaments.id)
    )
    .where(
      and(
        eq(schema.playerTournamentStats.playerId, playerId),
        ...buildPlayerTournamentFilters(filters),
        playedInRange.length > 0
          ? exists(
              db
                .select({ one: sql`1` })
                .from(schema.playerMatchStats)
                .innerJoin(
                  schema.matches,
                  eq(schema.matches.id, schema.playerMatchStats.matchId)
                )
                .where(
                  and(
                    eq(schema.playerMatchStats.playerId, playerId),
                    eq(schema.matches.tournamentId, schema.tournaments.id),
                    ...playedInRange
                  )
                )
            )
          : undefined
      )
    )
    .orderBy(desc(schema.tournaments.endTime));

  return rows.map((row) =>
    PlayerTournamentListItemSchema.parse({
      ...row,
      ruleset: row.ruleset as Ruleset,
      verificationStatus: row.verificationStatus as VerificationStatus,
      submittedByUsername: null,
      verifiedByUsername: row.verifiedByUsername ?? null,
    })
  );
}

/**
 * The tournaments a player played in but has no stats for. Stats exist only
 * for Verified tournaments, so this covers every unverified one, and a
 * Verified one before the weekly rating run computes its stats. Playing
 * means at least UNVERIFIED_HISTORY_MIN_SCORE on a beatmap the tournament
 * pooled, whatever the status of the score, game and match: a tournament's
 * rejection reaches all three. With a date range, the score must come from a
 * match that started within it.
 */
export async function listPlayerTournamentsWithoutStats(
  db: DatabaseClient,
  playerId: number,
  filters: PlayerHistoryFilters
): Promise<PlayerTournamentHistoryItem[]> {
  const rows = await db
    .select(tournamentListItemColumns)
    .from(schema.tournaments)
    .where(
      and(
        or(
          ne(
            schema.tournaments.verificationStatus,
            VerificationStatus.Verified
          ),
          notExists(
            db
              .select({ one: sql`1` })
              .from(schema.playerTournamentStats)
              .where(
                eq(
                  schema.playerTournamentStats.tournamentId,
                  schema.tournaments.id
                )
              )
          )
        ),
        exists(
          db
            .select({ one: sql`1` })
            .from(schema.matches)
            .innerJoin(
              schema.games,
              eq(schema.games.matchId, schema.matches.id)
            )
            .innerJoin(
              schema.joinPooledBeatmaps,
              and(
                eq(
                  schema.joinPooledBeatmaps.tournamentsPooledInId,
                  schema.matches.tournamentId
                ),
                eq(
                  schema.joinPooledBeatmaps.pooledBeatmapsId,
                  schema.games.beatmapId
                )
              )
            )
            .innerJoin(
              schema.gameScores,
              eq(schema.gameScores.gameId, schema.games.id)
            )
            .where(
              and(
                eq(schema.matches.tournamentId, schema.tournaments.id),
                eq(schema.gameScores.playerId, playerId),
                gte(schema.gameScores.score, UNVERIFIED_HISTORY_MIN_SCORE),
                ...buildPlayedInRangeFilters(filters)
              )
            )
        ),
        // Keeps the two lists apart while a rejected tournament still holds
        // stats from before its rejection.
        notExists(
          db
            .select({ one: sql`1` })
            .from(schema.playerTournamentStats)
            .where(
              and(
                eq(schema.playerTournamentStats.playerId, playerId),
                eq(
                  schema.playerTournamentStats.tournamentId,
                  schema.tournaments.id
                )
              )
            )
        ),
        ...buildPlayerTournamentFilters(filters)
      )
    );

  return rows.map((row) =>
    PlayerTournamentHistoryItemSchema.parse({
      ...row,
      ruleset: row.ruleset as Ruleset,
      verificationStatus: row.verificationStatus as VerificationStatus,
      submittedByUsername: null,
      verifiedByUsername: row.verifiedByUsername ?? null,
      matchesWon: null,
      matchesLost: null,
    })
  );
}

/**
 * One history from both lists, newest first by end date, or start date
 * without one; undated last, then the newest ID first.
 */
export function mergePlayerTournamentHistory(
  withStats: PlayerTournamentListItem[],
  withoutStats: PlayerTournamentHistoryItem[]
): PlayerTournamentHistoryItem[] {
  return [...withStats, ...withoutStats].sort((a, b) => {
    const left = a.endTime ?? a.startTime;
    const right = b.endTime ?? b.startTime;

    if (left !== right) {
      if (left === null) return 1;
      if (right === null) return -1;
      // Both lists read the same columns, so string order is time order.
      return left < right ? 1 : -1;
    }

    return b.id - a.id;
  });
}

/** Both lists, with the same filters, as one history. */
export async function listPlayerTournamentHistory(
  db: DatabaseClient,
  playerId: number,
  filters: PlayerHistoryFilters
): Promise<PlayerTournamentHistoryItem[]> {
  const [withStats, withoutStats] = await Promise.all([
    listPlayerStatsTournaments(db, playerId, filters),
    listPlayerTournamentsWithoutStats(db, playerId, filters),
  ]);

  return mergePlayerTournamentHistory(withStats, withoutStats);
}
