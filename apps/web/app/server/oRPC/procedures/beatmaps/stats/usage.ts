import { and, asc, desc, eq, ne, or, sql } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { VerificationStatus } from '@otr/core/osu';
import type { DatabaseClient } from '@/lib/db';
import type {
  BeatmapTournamentUsage,
  BeatmapStatsSummary,
} from '@/lib/orpc/schema/beatmapStats';

import {
  summarizeFreemodPicks,
  summarizePoolDisplayMods,
} from '../../beatmapStatsHelpers';
import {
  reviewerUsernameSql,
  tournamentPendingRatingSql,
} from '../../shared/verificationDetails';
import { joinScoreParents, type BeatmapFilters } from './filters';
import { summarizeUsageOverTime } from './summaries';

async function getUsageCounts(
  db: DatabaseClient,
  { beatmapId, verifiedGameFilter }: BeatmapFilters
): Promise<BeatmapStatsSummary> {
  const countGames = () =>
    db
      .select({
        totalGameCount: sql<number>`COUNT(DISTINCT ${schema.games.id})`,
      })
      .from(schema.games)
      .innerJoin(schema.matches, eq(schema.matches.id, schema.games.matchId))
      .innerJoin(
        schema.tournaments,
        eq(schema.tournaments.id, schema.matches.tournamentId)
      );
  const [[verified], [played], [pooled]] = await Promise.all([
    countGames().where(verifiedGameFilter),
    // Unverified tournaments still earn usage credit for every game.
    countGames().where(
      and(
        eq(schema.games.beatmapId, beatmapId),
        or(
          ne(
            schema.tournaments.verificationStatus,
            VerificationStatus.Verified
          ),
          and(
            eq(schema.matches.verificationStatus, VerificationStatus.Verified),
            eq(schema.games.verificationStatus, VerificationStatus.Verified)
          )
        )
      )
    ),
    // Unfiltered by verification; verifiedTournamentCount reports the verified subset
    db
      .select({
        totalTournamentCount: sql<number>`COUNT(DISTINCT ${schema.joinPooledBeatmaps.tournamentsPooledInId})`,
        verifiedTournamentCount: sql<number>`COUNT(DISTINCT ${schema.joinPooledBeatmaps.tournamentsPooledInId}) FILTER (WHERE ${schema.tournaments.verificationStatus} = ${VerificationStatus.Verified})`,
        playedTournamentCount: sql<number>`COUNT(DISTINCT ${schema.joinPooledBeatmaps.tournamentsPooledInId}) FILTER (WHERE ${schema.games.id} IS NOT NULL)`,
      })
      .from(schema.joinPooledBeatmaps)
      .innerJoin(
        schema.tournaments,
        eq(
          schema.tournaments.id,
          schema.joinPooledBeatmaps.tournamentsPooledInId
        )
      )
      .leftJoin(
        schema.matches,
        eq(schema.matches.tournamentId, schema.tournaments.id)
      )
      .leftJoin(
        schema.games,
        and(
          eq(schema.games.matchId, schema.matches.id),
          eq(schema.games.beatmapId, beatmapId)
        )
      )
      .where(eq(schema.joinPooledBeatmaps.pooledBeatmapsId, beatmapId)),
  ]);
  return {
    totalGameCount: Number(verified?.totalGameCount ?? 0),
    totalTournamentCount: Number(pooled?.totalTournamentCount ?? 0),
    verifiedTournamentCount: Number(pooled?.verifiedTournamentCount ?? 0),
    totalPlayedGameCount: Number(played?.totalGameCount ?? 0),
    pooledPlayedTournamentCount: Number(pooled?.playedTournamentCount ?? 0),
  };
}

function getPooledTournaments(db: DatabaseClient, beatmapId: number) {
  return (
    db
      .select({
        tournamentId: schema.tournaments.id,
        tournamentName: schema.tournaments.name,
        tournamentStartTime: schema.tournaments.startTime,
        tournamentEndTime: schema.tournaments.endTime,
        tournamentLobbySize: schema.tournaments.lobbySize,
        tournamentVerificationStatus: schema.tournaments.verificationStatus,
        tournamentRejectionReason: schema.tournaments.rejectionReason,
        tournamentVerifiedByUsername: reviewerUsernameSql(
          schema.tournaments.verifiedByUserId
        ),
        tournamentPendingRating: tournamentPendingRatingSql(schema.tournaments),
        tournamentRankRangeLowerBound: schema.tournaments.rankRangeLowerBound,
        gameCount: sql<number>`COUNT(DISTINCT ${schema.games.id})`,
        firstPlayedAt: sql<string | null>`MIN(${schema.games.startTime})`,
        // MODE() ignores nulls, so this is null exactly when there are no verified games here
        mostCommonMods: sql<
          number | null
        >`MODE() WITHIN GROUP (ORDER BY ${schema.games.mods})`,
      })
      .from(schema.joinPooledBeatmaps)
      .innerJoin(
        schema.tournaments,
        eq(
          schema.tournaments.id,
          schema.joinPooledBeatmaps.tournamentsPooledInId
        )
      )
      .leftJoin(
        schema.matches,
        and(
          eq(schema.matches.tournamentId, schema.tournaments.id),
          eq(schema.matches.verificationStatus, VerificationStatus.Verified)
        )
      )
      .leftJoin(
        schema.games,
        and(
          eq(schema.games.matchId, schema.matches.id),
          eq(schema.games.beatmapId, beatmapId),
          eq(schema.games.verificationStatus, VerificationStatus.Verified)
        )
      )
      .where(eq(schema.joinPooledBeatmaps.pooledBeatmapsId, beatmapId))
      // Postgres infers the functional dependency for the other tournaments columns
      .groupBy(schema.tournaments.id)
      .orderBy(desc(sql`COUNT(DISTINCT ${schema.games.id})`))
  );
}

export async function getBeatmapUsage(
  db: DatabaseClient,
  filters: BeatmapFilters
) {
  const { beatmapId, verifiedGameFilter, verifiedScoreFilter } = filters;
  const quarter = sql<string>`TO_CHAR(${schema.games.startTime}, 'YYYY-"Q"Q')`;
  const [summary, usageRows, tournamentRows, scoreCounts, freemodPickRows] =
    await Promise.all([
      getUsageCounts(db, filters),
      db
        .select({
          quarter,
          gameCount: sql<number>`COUNT(DISTINCT ${schema.games.id})`,
        })
        .from(schema.games)
        .innerJoin(schema.matches, eq(schema.matches.id, schema.games.matchId))
        .innerJoin(
          schema.tournaments,
          eq(schema.tournaments.id, schema.matches.tournamentId)
        )
        .where(verifiedGameFilter)
        .groupBy(quarter)
        .orderBy(quarter),
      getPooledTournaments(db, beatmapId),
      joinScoreParents(
        db
          .select({
            tournamentId: schema.tournaments.id,
            scoreCount: sql<number>`COUNT(*)`,
          })
          .from(schema.gameScores)
          .$dynamic()
      )
        .where(verifiedScoreFilter)
        .groupBy(schema.tournaments.id),
      // Distinct (game, game mods, score mods) rows; freemod detection stays
      // in TS via deriveGameIsFreeMod so the convention matches everywhere.
      joinScoreParents(
        db
          .select({
            tournamentId: schema.tournaments.id,
            gameId: schema.games.id,
            gameMods: schema.games.mods,
            scoreMods: schema.gameScores.mods,
            scoreCount: sql<number>`COUNT(*)`,
          })
          .from(schema.gameScores)
          .$dynamic()
      )
        .where(verifiedScoreFilter)
        .groupBy(
          schema.tournaments.id,
          schema.games.id,
          schema.games.mods,
          schema.gameScores.mods
        )
        .orderBy(asc(schema.games.id), asc(schema.gameScores.mods)),
    ]);

  const scoreCountByTournament = new Map(
    scoreCounts.map((row) => [row.tournamentId, Number(row.scoreCount)])
  );

  const picks = freemodPickRows.map((row) => ({
    ...row,
    scoreCount: Number(row.scoreCount),
  }));
  const poolModsByTournament = summarizePoolDisplayMods(picks);
  const tournaments: BeatmapTournamentUsage[] = tournamentRows.map((row) => {
    const poolMods = poolModsByTournament.get(row.tournamentId);

    return {
      tournament: {
        id: row.tournamentId,
        name: row.tournamentName,
      },
      gameCount: Number(row.gameCount),
      scoreCount: scoreCountByTournament.get(row.tournamentId) ?? 0,
      rankRangeLowerBound: row.tournamentRankRangeLowerBound,
      lobbySize: row.tournamentLobbySize,
      startTime: row.tournamentStartTime,
      endTime: row.tournamentEndTime,
      verificationStatus:
        row.tournamentVerificationStatus as VerificationStatus,
      rejectionReason: row.tournamentRejectionReason,
      verifiedByUsername: row.tournamentVerifiedByUsername ?? null,
      pendingRating: row.tournamentPendingRating,
      // Falls back to the games' mode only when no verified score resolved the pool
      mostCommonMods: poolMods
        ? poolMods.mods
        : row.mostCommonMods == null
          ? null
          : Number(row.mostCommonMods),
      mostCommonModsFreemod: poolMods?.freemod ?? false,
    };
  });

  return {
    summary,
    tournaments,
    freemodPicks: summarizeFreemodPicks(picks),
    usageOverTime: summarizeUsageOverTime(
      usageRows,
      tournamentRows,
      new Date()
    ),
  };
}
