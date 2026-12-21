import { and, eq, inArray } from 'drizzle-orm';
import { Ruleset, Team, TeamType, VerificationStatus } from '@otr/core/osu';

import type { DatabaseClient } from '../db';
import type { Logger } from '../logging/logger';
import * as schema from '@otr/core/db/schema';
import {
  TournamentStatsCalculator,
  type MatchProcessingResult,
  type PlayerMatchStatRecord,
  type StatsCalculationSuccess,
  type StatsMatch,
  type StatsTournament,
} from './index';

/** Skipped: nothing to calculate, which is expected. Failed: the calculation broke. */
export type TournamentStatsOutcome =
  | { status: 'processed' }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; reason: string };

interface TournamentStatsServiceOptions {
  db: DatabaseClient;
  logger: Logger;
  calculator: TournamentStatsCalculator;
}

export class TournamentStatsService {
  private readonly db: DatabaseClient;
  private readonly logger: Logger;
  private readonly calculator: TournamentStatsCalculator;

  constructor(options: TournamentStatsServiceOptions) {
    this.db = options.db;
    this.logger = options.logger;
    this.calculator = options.calculator;
  }

  async processTournamentStats(
    tournamentId: number
  ): Promise<TournamentStatsOutcome> {
    const tournament = await this.loadTournamentWithAllData(tournamentId);

    if (!tournament) {
      this.logger.error('Tournament not found for stats processing', {
        tournamentId,
      });
      return { status: 'skipped', reason: 'The tournament no longer exists' };
    }

    if (tournament.verificationStatus !== VerificationStatus.Verified) {
      this.logger.error(
        `Stats processing triggered for unverified tournament [Id: ${tournament.id} | Status: ${tournament.verificationStatus}]`,
        {
          tournamentId,
          verificationStatus: tournament.verificationStatus,
        }
      );
      return { status: 'skipped', reason: 'The tournament is not verified' };
    }

    const result = this.calculator.calculateAllStatistics(tournament);

    if (!result.success) {
      if (result.unresolvedMatchIds?.length && tournament.lobbySize === 1) {
        await this.db.transaction((tx) =>
          this.syncRosterIssues(tx, tournament, result.unresolvedMatchIds!)
        );
        this.logger.info(
          'Deferred tournament statistics for roster decisions',
          { tournamentId, matchIds: result.unresolvedMatchIds }
        );
        return { status: 'skipped', reason: 'Waiting for roster decisions' };
      }
      this.logger.error(
        `Failed to calculate statistics for tournament ${tournament.id}: ${result.errorMessage ?? 'Unknown error'}`,
        {
          tournamentId: tournament.id,
          error: result.errorMessage,
        }
      );
      return {
        status: 'failed',
        reason: `Calculating statistics failed: ${result.errorMessage ?? 'Unknown error'}`,
      };
    }

    if (result.skippedMatchIds.length > 0) {
      this.logger.warn(
        `Skipped ${result.skippedMatchIds.length} verified matches of tournament ${tournament.id} with no verified scores or rating changes`,
        {
          tournamentId: tournament.id,
          skippedMatchIds: result.skippedMatchIds,
        }
      );
    }

    if ((await this.persistCalculationResults(tournament, result)) === 'held') {
      this.logger.info('Deferred statistics for an explicit roster decision', {
        tournamentId,
      });
      return { status: 'skipped', reason: 'Waiting for roster decisions' };
    }

    this.logger.info(
      `Tournament ${tournament.id} statistics processed successfully [Matches: ${result.verifiedMatchesCount} | PlayerTournamentStats: ${result.playerTournamentStatsCount} | PlayerMatchStats: ${result.playerMatchStatsCount}]`,
      {
        tournamentId: tournament.id,
        verifiedMatches: result.verifiedMatchesCount,
        playerTournamentStats: result.playerTournamentStatsCount,
        playerMatchStats: result.playerMatchStatsCount,
      }
    );

    return { status: 'processed' };
  }

  private async loadTournamentWithAllData(
    tournamentId: number
  ): Promise<StatsTournament | null> {
    const tournamentRow = await this.db.query.tournaments.findFirst({
      where: eq(schema.tournaments.id, tournamentId),
      columns: {
        id: true,
        lobbySize: true,
        maxRosterSize: true,
        verificationStatus: true,
      },
      with: {
        matches: {
          // Keep reductions stable across rewrites of the same native data.
          orderBy: [schema.matches.id],
          columns: {
            id: true,
            rosterResolution: true,
            verificationStatus: true,
          },
          with: {
            games: {
              orderBy: [schema.games.id],
              columns: {
                id: true,
                matchId: true,
                teamType: true,
                verificationStatus: true,
              },
              with: {
                gameScores: {
                  orderBy: [schema.gameScores.id],
                  columns: {
                    id: true,
                    gameId: true,
                    playerId: true,
                    score: true,
                    placement: true,
                    accuracy: true,
                    statGreat: true,
                    statOk: true,
                    statMeh: true,
                    statMiss: true,
                    statGood: true,
                    statPerfect: true,
                    team: true,
                    ruleset: true,
                    verificationStatus: true,
                  },
                },
                gameRosters: {
                  columns: {
                    id: true,
                    team: true,
                    roster: true,
                    score: true,
                    gameId: true,
                  },
                },
              },
            },
            matchRosters: {
              columns: {
                id: true,
                team: true,
                roster: true,
                score: true,
                matchId: true,
              },
            },
            ratingAdjustments: {
              columns: {
                id: true,
                playerId: true,
                ratingBefore: true,
                ratingAfter: true,
              },
            },
          },
        },
      },
    });

    if (!tournamentRow) {
      return null;
    }

    return {
      id: tournamentRow.id,
      lobbySize: tournamentRow.lobbySize,
      maxRosterSize: tournamentRow.maxRosterSize,
      verificationStatus:
        tournamentRow.verificationStatus as VerificationStatus,
      matches:
        tournamentRow.matches?.map((match): StatsMatch => ({
          id: match.id,
          rosterResolution: match.rosterResolution,
          verificationStatus: match.verificationStatus as VerificationStatus,
          games:
            match.games?.map((game): StatsMatch['games'][number] => ({
              id: game.id,
              teamType: game.teamType as TeamType,
              matchId: game.matchId,
              verificationStatus: game.verificationStatus as VerificationStatus,
              scores:
                game.gameScores?.map((score) => ({
                  id: score.id,
                  gameId: score.gameId,
                  playerId: score.playerId,
                  score: score.score,
                  placement: score.placement,
                  accuracy: score.accuracy,
                  statGreat: score.statGreat,
                  statOk: score.statOk,
                  statMeh: score.statMeh,
                  statMiss: score.statMiss,
                  statGood: score.statGood,
                  statPerfect: score.statPerfect,
                  team: score.team as Team,
                  ruleset: score.ruleset as Ruleset,
                  verificationStatus:
                    score.verificationStatus as VerificationStatus,
                })) ?? [],
              rosters:
                game.gameRosters?.map((roster) => ({
                  id: roster.id,
                  team: roster.team as Team,
                  roster: roster.roster ?? [],
                  score: roster.score,
                  gameId: roster.gameId,
                })) ?? [],
            })) ?? [],
          playerRatingAdjustments:
            match.ratingAdjustments?.map((adjustment) => ({
              id: adjustment.id,
              playerId: adjustment.playerId,
              ratingBefore: adjustment.ratingBefore,
              ratingAfter: adjustment.ratingAfter,
            })) ?? [],
        })) ?? [],
    };
  }

  /** Recheck all roster evidence under the same locks before changing
   * either the admin queue or the published results. */
  private async syncRosterIssues(
    tx: Parameters<Parameters<DatabaseClient['transaction']>[0]>[0],
    tournament: StatsTournament,
    unresolved: number[]
  ) {
    const verifiedMatches = tournament.matches.filter(
      (m) => m.verificationStatus === VerificationStatus.Verified
    );
    const matchIds = verifiedMatches.map((m) => m.id);
    // The admin editor locks the tournament before its matches. Acquire
    // this lock now, before a later stats insert needs the parent FK.
    const [parent] = await tx
      .select({
        status: schema.tournaments.verificationStatus,
        lobbySize: schema.tournaments.lobbySize,
        maxRosterSize: schema.tournaments.maxRosterSize,
      })
      .from(schema.tournaments)
      .where(eq(schema.tournaments.id, tournament.id))
      .for('share');
    if (
      !parent ||
      parent.status !== tournament.verificationStatus ||
      parent.lobbySize !== tournament.lobbySize ||
      parent.maxRosterSize !== (tournament.maxRosterSize ?? null)
    )
      throw new Error('Tournament changed while calculating statistics');
    const decisions = await tx
      .select({
        id: schema.matches.id,
        roster: schema.matches.rosterResolution,
      })
      .from(schema.matches)
      .where(
        and(
          eq(schema.matches.tournamentId, tournament.id),
          eq(schema.matches.verificationStatus, VerificationStatus.Verified)
        )
      )
      .orderBy(schema.matches.id)
      .for('share');
    const previous = new Map(
      verifiedMatches.map((m) => [
        m.id,
        JSON.stringify(m.rosterResolution ?? null),
      ])
    );
    if (
      decisions.length !== matchIds.length ||
      decisions.some((d) => previous.get(d.id) !== JSON.stringify(d.roster))
    )
      throw new Error('Roster changed while calculating tournament statistics');

    const gameSnapshot = new Map(
      verifiedMatches.flatMap((m) => m.games.map((g) => [g.id, g] as const))
    );
    const games = await tx
      .select({
        id: schema.games.id,
        matchId: schema.games.matchId,
        mode: schema.games.teamType,
        status: schema.games.verificationStatus,
      })
      .from(schema.games)
      .where(inArray(schema.games.matchId, matchIds))
      .orderBy(schema.games.id)
      .for('share');
    if (
      games.length !== gameSnapshot.size ||
      games.some((g) => {
        const prior = gameSnapshot.get(g.id);
        return (
          !prior ||
          prior.matchId !== g.matchId ||
          prior.teamType !== g.mode ||
          prior.verificationStatus !== g.status
        );
      })
    )
      throw new Error('Games changed while calculating tournament statistics');
    const scoreSnapshot = new Map(
      [...gameSnapshot.values()].flatMap((g) =>
        g.scores.map((s) => [s.id, s] as const)
      )
    );
    const scores = await tx
      .select({
        id: schema.gameScores.id,
        gameId: schema.gameScores.gameId,
        playerId: schema.gameScores.playerId,
        score: schema.gameScores.score,
        team: schema.gameScores.team,
        status: schema.gameScores.verificationStatus,
      })
      .from(schema.gameScores)
      .where(inArray(schema.gameScores.gameId, [...gameSnapshot.keys()]))
      .orderBy(schema.gameScores.id)
      .for('share');
    if (
      scores.length !== scoreSnapshot.size ||
      scores.some((s) => {
        const prior = scoreSnapshot.get(s.id);
        return (
          !prior ||
          prior.gameId !== s.gameId ||
          prior.playerId !== s.playerId ||
          prior.team !== s.team ||
          prior.score !== s.score ||
          prior.verificationStatus !== s.status
        );
      })
    )
      throw new Error('Scores changed while calculating tournament statistics');

    const held = new Set(unresolved);
    const settled = matchIds.filter((id) => !held.has(id));
    if (settled.length)
      await tx
        .delete(schema.matchRosterIssues)
        .where(
          and(
            inArray(schema.matchRosterIssues.matchId, settled),
            inArray(schema.matchRosterIssues.reason, [
              'statistics',
              'restoration',
            ])
          )
        );
    if (held.size)
      await tx
        .insert(schema.matchRosterIssues)
        .values([...held].map((matchId) => ({ matchId, reason: 'statistics' })))
        .onConflictDoNothing();
  }

  private async persistCalculationResults(
    tournament: StatsTournament,
    result: StatsCalculationSuccess
  ) {
    const playerMatchStats = this.extractPlayerMatchStats(result.matches);
    const matchRosters = this.extractMatchRosters(result.matches);
    const gameRosters = this.extractGameRosters(result.matches);
    const playerTournamentStats = result.playerTournamentStats;

    // Every verified match and game is cleared, not only those with results,
    // so one the calculation skips keeps no rosters or stats from before.
    const verifiedMatches = tournament.matches.filter(
      (match) => match.verificationStatus === VerificationStatus.Verified
    );
    const matchIds = verifiedMatches.map((match) => match.id);
    const gameIds = verifiedMatches.flatMap((match) =>
      match.games.map((game) => game.id)
    );

    return this.db.transaction(async (tx) => {
      if (tournament.lobbySize === 1 && matchIds.length) {
        await this.syncRosterIssues(tx, tournament, []);
        // Explicit holds outlive inferred answers. Only an admin's confirmation
        // can release a merged lobby or a cleared roster decision.
        const [held] = await tx
          .select({ id: schema.matchRosterIssues.matchId })
          .from(schema.matchRosterIssues)
          .where(inArray(schema.matchRosterIssues.matchId, matchIds))
          .limit(1)
          .for('share');
        if (held) return 'held' as const;
      }
      if (gameIds.length > 0) {
        await tx
          .delete(schema.gameRosters)
          .where(inArray(schema.gameRosters.gameId, gameIds));
      }

      if (matchIds.length > 0) {
        await tx
          .delete(schema.matchRosters)
          .where(inArray(schema.matchRosters.matchId, matchIds));

        await tx
          .delete(schema.playerMatchStats)
          .where(inArray(schema.playerMatchStats.matchId, matchIds));
      }

      await tx
        .delete(schema.playerTournamentStats)
        .where(eq(schema.playerTournamentStats.tournamentId, tournament.id));

      if (gameRosters.length > 0) {
        await tx.insert(schema.gameRosters).values(gameRosters);
      }

      if (matchRosters.length > 0) {
        await tx.insert(schema.matchRosters).values(matchRosters);
      }

      if (playerMatchStats.length > 0) {
        await tx.insert(schema.playerMatchStats).values(playerMatchStats);
      }

      if (playerTournamentStats.length > 0) {
        await tx
          .insert(schema.playerTournamentStats)
          .values(playerTournamentStats);
      }
    });
  }

  private extractPlayerMatchStats(
    matches: MatchProcessingResult[]
  ): PlayerMatchStatRecord[] {
    return matches.flatMap((match) => match.playerMatchStats);
  }

  private extractMatchRosters(matches: MatchProcessingResult[]) {
    return matches.flatMap((match) =>
      match.matchRosters.map((roster) => ({
        matchId: match.matchId,
        team: roster.team as Team,
        roster: roster.roster,
        score: roster.score,
      }))
    );
  }

  private extractGameRosters(matches: MatchProcessingResult[]) {
    return matches.flatMap((match) =>
      match.gameRosters.flatMap((game) =>
        game.rosters.map((roster) => ({
          gameId: game.gameId,
          team: roster.team as Team,
          roster: roster.roster,
          score: roster.score,
        }))
      )
    );
  }
}
