import type { RosterSides } from '@otr/core/osu/roster';
import { inferTournament, type InferredSeries } from '@otr/core/osu/inference';
import { Team, TeamType, VerificationStatus } from '@otr/core/osu';

import { calculateOtrMatchCosts } from './match-cost-calculator';
import type {
  MatchProcessingResult,
  PlayerMatchStatRecord,
  PlayerTournamentStatRecord,
  StatsCalculationResult,
  StatsCalculationFailure,
  StatsMatch,
  StatsTournament,
  StatsGame,
  StatsScore,
} from './types';

interface GameProcessingResult {
  gameId: number;
  rosters: Array<{
    team: Team;
    roster: number[];
    score: number;
  }>;
  verifiedScores: StatsScore[];
  winningRoster: { team: Team; roster: number[]; score: number } | null;
}

const ensureVerified = <T extends { verificationStatus: VerificationStatus }>(
  items: T[]
) =>
  items.filter(
    (item) => item.verificationStatus === VerificationStatus.Verified
  );

const uniqueNumbers = (values: Iterable<number>) => Array.from(new Set(values));

const sanitizeNumber = (value: number) => (Number.isFinite(value) ? value : 0);

const average = (values: number[]) => {
  if (values.length === 0) {
    return 0;
  }

  const total = values.reduce((sum, value) => sum + sanitizeNumber(value), 0);
  return sanitizeNumber(total / values.length);
};

/** The key with the highest value, or null when the highest value is shared. */
const soleLeader = <K>(values: Map<K, number>): K | null => {
  let leader: K | null = null;
  let best = Number.NEGATIVE_INFINITY;
  let shared = false;

  for (const [key, value] of values.entries()) {
    if (value > best) {
      best = value;
      leader = key;
      shared = false;
    } else if (value === best) {
      shared = true;
    }
  }

  return shared ? null : leader;
};

const generateGameRosters = (game: StatsGame, scores: StatsScore[]) => {
  if (scores.length === 0) {
    return [];
  }

  const rosterMap = new Map<Team, { players: Set<number>; total: number }>();

  for (const score of scores) {
    const entry = rosterMap.get(score.team) ?? {
      players: new Set<number>(),
      total: 0,
    };
    entry.players.add(score.playerId);
    entry.total += score.score;
    rosterMap.set(score.team, entry);
  }

  return Array.from(rosterMap.entries()).map(([team, entry]) => ({
    team,
    roster: Array.from(entry.players),
    score: entry.total,
    gameId: game.id,
  }));
};

const generateMatchRosters = (
  matchId: number,
  gameResults: GameProcessingResult[],
  sides: RosterSides | null
) => {
  if (sides) {
    return sides.map((roster) => ({
      matchId,
      team: Team.NoTeam,
      roster,
      score: gameResults.filter(
        (g) => g.winningRoster && roster.includes(g.winningRoster.roster[0]!)
      ).length,
    }));
  }
  if (gameResults.length === 0) {
    return [];
  }

  const rosterMap = new Map<Team, Set<number>>();
  const points = new Map<Team, number>();

  for (const result of gameResults) {
    for (const roster of result.rosters) {
      const existing = rosterMap.get(roster.team) ?? new Set<number>();
      roster.roster.forEach((playerId) => existing.add(playerId));
      rosterMap.set(roster.team, existing);
    }

    if (result.winningRoster) {
      const { team } = result.winningRoster;
      points.set(team, (points.get(team) ?? 0) + 1);
    }
  }

  return Array.from(rosterMap.entries()).map(([team, players]) => ({
    matchId,
    team,
    roster: Array.from(players),
    score: points.get(team) ?? 0,
  }));
};

/**
 * Whether the player lost the match: they did not win it, and another team won
 * more games than a team they played for. A drawn match is neither a win nor a
 * loss. Player profiles count losses from the stored rosters by the same rule,
 * so the two agree for a player who played for more than one team.
 */
const lostMatch = (
  matchRosters: MatchProcessingResult['matchRosters'],
  stat: PlayerMatchStatRecord
) =>
  !stat.won &&
  matchRosters.some(
    (own) =>
      own.roster.includes(stat.playerId) &&
      matchRosters.some((other) => other.score > own.score)
  );

export class TournamentStatsCalculator {
  calculateAllStatistics(tournament: StatsTournament): StatsCalculationResult {
    if (tournament.verificationStatus !== VerificationStatus.Verified) {
      return {
        success: false,
        errorMessage: `Tournament ${tournament.id} is not verified (status: ${tournament.verificationStatus})`,
      };
    }

    const verifiedMatches = ensureVerified(tournament.matches);

    if (verifiedMatches.length === 0) {
      return {
        success: false,
        errorMessage: `No verified matches found for tournament ${tournament.id}`,
      };
    }

    const matchResults: MatchProcessingResult[] = [];
    const skippedMatchIds: number[] = [];
    const unresolvedMatchIds: number[] = [];
    let totalPlayerMatchStats = 0;

    const series = verifiedMatches.map((match) => ({
      id: match.id,
      match,
      decision: match.rosterResolution,
      games: ensureVerified(match.games)
        .map((game) => ({ ...game, scores: ensureVerified(game.scores) }))
        .filter((game) => game.scores.length >= 2),
    }));
    const rosters =
      tournament.lobbySize === 1
        ? inferTournament(series, tournament.maxRosterSize)
        : null;
    for (const { match, games } of series) {
      const matchResult = this.processMatch(
        match,
        tournament.lobbySize,
        games,
        rosters?.matches.get(match.id)
      );
      if (!matchResult) {
        skippedMatchIds.push(match.id);
        continue;
      }

      if ('errorMessage' in matchResult) {
        if (!matchResult.unresolvedMatchIds) return matchResult;
        unresolvedMatchIds.push(...matchResult.unresolvedMatchIds);
        continue;
      }
      matchResults.push(matchResult);
      totalPlayerMatchStats += matchResult.playerMatchStats.length;
    }

    if (unresolvedMatchIds.length) {
      return {
        success: false,
        unresolvedMatchIds,
        errorMessage: `Cannot determine the opponents for verified match ${unresolvedMatchIds.join(', ')}`,
      };
    }
    if (matchResults.length === 0) {
      return {
        success: false,
        errorMessage: `No verified match in tournament ${tournament.id} has verified scores and rating changes`,
      };
    }

    const playerTournamentStats = this.aggregateTournamentStats(
      tournament,
      verifiedMatches,
      matchResults,
      rosters?.groups
    );

    return {
      success: true,
      verifiedMatchesCount: verifiedMatches.length,
      skippedMatchIds,
      playerMatchStatsCount: totalPlayerMatchStats,
      playerTournamentStatsCount: playerTournamentStats.length,
      matches: matchResults,
      playerTournamentStats,
    };
  }

  /**
   * The match's rosters and player stats, or null when the rating run skips
   * it too: no game with two verified scores, or no rating changes.
   * Return a failure for an ambiguous rated match so
   * nothing is replaced until its participants can be established.
   */
  private processMatch(
    match: StatsMatch,
    lobbySize: number,
    countedGames: StatsGame[],
    resolved?: InferredSeries
  ): MatchProcessingResult | StatsCalculationFailure | null {
    if (match.verificationStatus !== VerificationStatus.Verified) {
      return null;
    }

    if (match.playerRatingAdjustments.length === 0) {
      return null;
    }

    if (!countedGames.length) return null;
    const sides = resolved && !resolved.native ? resolved.sides : null;
    // Replacing only a subset would erase the other rated matches.
    if (
      lobbySize === 1
        ? !resolved?.sides
        : countedGames.some((g) => g.teamType === TeamType.HeadToHead)
    ) {
      return {
        success: false,
        unresolvedMatchIds: [match.id],
        errorMessage: `Cannot determine the opponents for verified match ${match.id}`,
      };
    }
    const gameResults = countedGames.map((game) =>
      this.processGame(game, sides !== null)
    );
    const matchRosters = generateMatchRosters(match.id, gameResults, sides);
    const playerMatchStats = this.generatePlayerMatchStatistics(
      match,
      countedGames,
      gameResults,
      matchRosters
    );

    return {
      matchId: match.id,
      matchRosters,
      gameRosters: gameResults.map((result) => ({
        gameId: result.gameId,
        rosters: result.rosters,
      })),
      playerMatchStats,
    };
  }

  private processGame(game: StatsGame, duel: boolean): GameProcessingResult {
    const verifiedScores = [...game.scores].sort((a, b) => b.score - a.score);
    // Keep each map's source colors, even if both players wore the same one.
    const rosters = duel
      ? verifiedScores.map((s) => ({
          team: s.team,
          roster: [s.playerId],
          score: s.score,
        }))
      : generateGameRosters(game, verifiedScores);
    const winningRoster = soleLeader(new Map(rosters.map((r) => [r, r.score])));
    return { gameId: game.id, rosters, verifiedScores, winningRoster };
  }

  private generatePlayerMatchStatistics(
    match: StatsMatch,
    verifiedGames: StatsGame[],
    gameResults: GameProcessingResult[],
    matchRosters: Array<{
      team: Team;
      roster: number[];
      score: number;
    }>
  ): PlayerMatchStatRecord[] {
    const matchCosts = calculateOtrMatchCosts(verifiedGames);
    const playerScores = new Map<number, StatsScore[]>();
    const winningPlayersByGame = new Map<number, number[]>();

    for (const result of gameResults) {
      if (result.winningRoster)
        winningPlayersByGame.set(result.gameId, result.winningRoster.roster);
      for (const score of result.verifiedScores) {
        const list = playerScores.get(score.playerId) ?? [];
        list.push(score);
        playerScores.set(score.playerId, list);
      }
    }

    // A drawn match has no winner, so nobody in it won.
    const winner = soleLeader(
      new Map(matchRosters.map((roster) => [roster, roster.score]))
    );

    const stats: PlayerMatchStatRecord[] = [];

    for (const [playerId, scores] of playerScores.entries()) {
      const gamesPlayed = scores.length;

      const averageScore = average(scores.map((score) => score.score));
      const averagePlacement = average(scores.map((score) => score.placement));
      const averageMisses = average(scores.map((score) => score.statMiss ?? 0));
      const averageAccuracy = average(scores.map((score) => score.accuracy));

      let gamesWon = 0;
      let gamesLost = 0;

      const uniqueGameIds = new Set(scores.map((score) => score.gameId));

      for (const gameId of uniqueGameIds) {
        const winners = winningPlayersByGame.get(gameId);
        if (!winners) continue;
        if (winners.includes(playerId)) {
          gamesWon += 1;
        } else {
          gamesLost += 1;
        }
      }

      const matchRoster = matchRosters.find((roster) =>
        roster.roster.includes(playerId)
      );
      const teammateIds = matchRoster
        ? uniqueNumbers(matchRoster.roster.filter((id) => id !== playerId))
        : [];
      const opponentIds = matchRosters
        .filter((roster) => roster !== matchRoster)
        .flatMap((roster) => roster.roster)
        .filter((id) => id !== playerId);

      const matchCost = sanitizeNumber(matchCosts.get(playerId) ?? 0);
      const won = winner !== null && matchRoster === winner;

      stats.push({
        playerId,
        matchId: match.id,
        matchCost,
        averageScore,
        averagePlacement,
        averageMisses,
        averageAccuracy,
        gamesPlayed,
        gamesWon,
        gamesLost,
        won,
        teammateIds,
        opponentIds: uniqueNumbers(opponentIds),
      });
    }

    return stats;
  }

  private aggregateTournamentStats(
    tournament: StatsTournament,
    matches: StatsMatch[],
    matchResults: MatchProcessingResult[],
    groups?: number[][]
  ): PlayerTournamentStatRecord[] {
    const active = new Set(
      matchResults.flatMap((m) => m.playerMatchStats.map((p) => p.playerId))
    );
    const teams = new Map<number, number[]>();
    for (const roster of groups ?? []) {
      const players = roster.filter((id) => active.has(id));
      for (const id of players) teams.set(id, players);
    }
    const matchById = new Map(
      matches.map((match) => [match.id, match] as const)
    );
    const aggregateMap = new Map<
      number,
      {
        matchStats: PlayerMatchStatRecord[];
        matchesLost: number;
        ratingDeltas: number[];
        teammateIds: Set<number>;
      }
    >();

    for (const matchResult of matchResults) {
      const match = matchById.get(matchResult.matchId);
      if (!match) {
        continue;
      }

      for (const stat of matchResult.playerMatchStats) {
        const adjustments = match.playerRatingAdjustments.filter(
          (adjustment) => adjustment.playerId === stat.playerId
        );

        if (adjustments.length === 0) {
          continue;
        }

        const entry = aggregateMap.get(stat.playerId) ?? {
          matchStats: [],
          matchesLost: 0,
          ratingDeltas: [],
          teammateIds: new Set<number>(),
        };

        entry.matchStats.push(stat);
        if (lostMatch(matchResult.matchRosters, stat)) {
          entry.matchesLost += 1;
        }
        adjustments.forEach((adjustment) => {
          entry.ratingDeltas.push(
            adjustment.ratingAfter - adjustment.ratingBefore
          );
        });
        stat.teammateIds.forEach((id) => entry.teammateIds.add(id));

        aggregateMap.set(stat.playerId, entry);
      }
    }

    const results: PlayerTournamentStatRecord[] = [];

    for (const [playerId, data] of aggregateMap.entries()) {
      if (data.ratingDeltas.length === 0 || data.matchStats.length === 0) {
        continue;
      }

      const matchesPlayed = data.matchStats.length;
      const matchesWon = data.matchStats.filter((stat) => stat.won).length;
      const { matchesLost } = data;
      const gamesPlayed = data.matchStats.reduce(
        (sum, stat) => sum + stat.gamesPlayed,
        0
      );
      const gamesWon = data.matchStats.reduce(
        (sum, stat) => sum + stat.gamesWon,
        0
      );
      const gamesLost = data.matchStats.reduce(
        (sum, stat) => sum + stat.gamesLost,
        0
      );

      const averageMatchCost = average(
        data.matchStats.map((stat) => stat.matchCost)
      );
      const averageScoreValue = average(
        data.matchStats.map((stat) => stat.averageScore)
      );
      const averagePlacement = average(
        data.matchStats.map((stat) => stat.averagePlacement)
      );
      const averageAccuracy = average(
        data.matchStats.map((stat) => stat.averageAccuracy)
      );

      const averageRatingDelta = average(data.ratingDeltas);

      results.push({
        playerId,
        tournamentId: tournament.id,
        averageRatingDelta,
        averageMatchCost,
        averageScore: Math.trunc(averageScoreValue),
        averagePlacement,
        averageAccuracy,
        matchesPlayed,
        matchesWon,
        matchesLost,
        gamesPlayed,
        gamesWon,
        gamesLost,
        matchWinRate: matchesPlayed > 0 ? matchesWon / matchesPlayed : 0,
        // Match records name only the players on that day. The tournament
        // roster also includes teammates connected through a substitute.
        teammateIds:
          teams.get(playerId)?.filter((id) => id !== playerId) ??
          Array.from(data.teammateIds),
      });
    }

    return results;
  }
}
