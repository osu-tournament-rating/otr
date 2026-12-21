import type { InferredSeries } from '@otr/core/osu/inference';
import { confirmedRosters, validRosters } from '@otr/core/osu/roster';
import { resolveDuel } from '@otr/core/osu/duel';
import {
  GameRejectionReason,
  MatchRejectionReason,
  MatchWarningFlags,
  TeamType,
  VerificationStatus,
} from '@otr/core/osu';

import type { AutomationMatch, AutomationTournament } from './types';
import { ensureMatchRosters, rosterOverlaps } from './rosters-helper';
import {
  addWarningFlag,
  countValidScores,
  isPlaceholderDate,
  isPreVerifiedOrVerified,
} from './utils';

export interface MatchAutomationChecksOptions {
  logger?: {
    trace(message: string, context?: Record<string, unknown>): void;
    info?(message: string, context?: Record<string, unknown>): void;
  };
}

export class MatchAutomationChecks {
  private readonly logger?: MatchAutomationChecksOptions['logger'];

  constructor(options: MatchAutomationChecksOptions = {}) {
    this.logger = options.logger;
  }

  process(
    match: AutomationMatch,
    tournament: AutomationTournament,
    result?: InferredSeries
  ): MatchRejectionReason {
    match.warningFlags = MatchWarningFlags.None;

    this.applyBeatmapWarning(match);
    this.applyNameFormatWarning(match);
    let rejection = result?.sides
      ? MatchRejectionReason.None
      : result &&
          (result.status !== 'invalid' ||
            match.games.some((g) =>
              isPreVerifiedOrVerified(g.verificationStatus)
            ))
        ? MatchRejectionReason.FailedTeamVsConversion
        : this.checkRosterIntegrity(match, tournament.lobbySize);

    if (
      match.games.some(
        (g) =>
          g.verificationStatus === VerificationStatus.PreRejected &&
          (g.rejectionReason & GameRejectionReason.FailedTeamVsConversion) !== 0
      )
    ) {
      rejection |= MatchRejectionReason.FailedTeamVsConversion;
    }
    rejection |= this.checkEndTime(match);
    rejection |= this.checkGameCounts(match);
    rejection |= this.checkNamePrefix(match, tournament);

    if (
      rejection !== MatchRejectionReason.None ||
      match.warningFlags !== MatchWarningFlags.None
    ) {
      this.logger?.trace('Match automation processed', {
        matchId: match.id,
        rejection,
        warningFlags: match.warningFlags,
      });
    }

    return rejection;
  }

  /** Run after the score and game checks, so a rejected spectator cannot
   * supply an opponent or prevent a real pair from being recognized. */
  checkDuel(
    match: AutomationMatch,
    tournament: AutomationTournament,
    result?: InferredSeries
  ) {
    if (tournament.lobbySize !== 1) return;
    // The validation view contains only eligible scores. A TeamVs game
    // whose sole problem is its colors may be supported by an H2H pair.
    const candidates = match.games.filter(
      (g) =>
        isPreVerifiedOrVerified(g.verificationStatus) ||
        (g.verificationStatus === VerificationStatus.PreRejected &&
          g.rejectionReason === GameRejectionReason.LobbySizeMismatch &&
          countValidScores(g.scores).length === 2)
    );
    const games = candidates.map((g) => ({
      teamType: g.teamType,
      scores: countValidScores(g.scores),
    }));
    const manual = confirmedRosters(
      tournament.lobbySize,
      games,
      match.rosterResolution
    );
    const hasHeadToHead = games.some((g) => g.teamType === TeamType.HeadToHead);
    const duel = result
      ? result.sides &&
        validRosters(
          games.filter((g) => g.scores.length >= 2),
          result.sides
        )
        ? result.sides
        : null
      : match.rosterResolution
        ? manual
        : resolveDuel(tournament.lobbySize, games);
    const ambiguous =
      !duel &&
      (hasHeadToHead ||
        candidates.some(
          (g) => g.rejectionReason === GameRejectionReason.LobbySizeMismatch
        ));
    if (!duel && !ambiguous) return;
    for (const game of candidates) {
      if (game.verificationStatus === VerificationStatus.Verified) continue;
      if (
        duel &&
        game.rejectionReason === GameRejectionReason.LobbySizeMismatch
      ) {
        game.verificationStatus = VerificationStatus.PreVerified;
        game.rejectionReason = GameRejectionReason.None;
      } else if (
        ambiguous &&
        (game.teamType === TeamType.HeadToHead ||
          game.rejectionReason === GameRejectionReason.LobbySizeMismatch)
      ) {
        game.verificationStatus = VerificationStatus.PreRejected;
        game.rejectionReason |= GameRejectionReason.FailedTeamVsConversion;
      }
    }
  }

  private checkEndTime(match: AutomationMatch): MatchRejectionReason {
    if (!match.endTime || isPlaceholderDate(match.endTime)) {
      this.logger?.trace('Match automation check: missing end time', {
        matchId: match.id,
        endTime: match.endTime,
      });
      return MatchRejectionReason.NoEndTime;
    }

    return MatchRejectionReason.None;
  }

  private checkGameCounts(match: AutomationMatch): MatchRejectionReason {
    if (match.games.length === 0) {
      this.logger?.trace('Match automation check: no games', {
        matchId: match.id,
      });
      return MatchRejectionReason.NoGames;
    }

    const validGames = match.games.filter((game) =>
      isPreVerifiedOrVerified(game.verificationStatus)
    );

    if (validGames.length === 0) {
      this.logger?.trace('Match automation check: no valid games', {
        matchId: match.id,
      });
      return MatchRejectionReason.NoValidGames;
    }

    if (validGames.length < 3) {
      this.logger?.trace('Match automation check: unexpected game count', {
        matchId: match.id,
        validGames: validGames.length,
      });
      return MatchRejectionReason.UnexpectedGameCount;
    }

    if (validGames.length === 3 || validGames.length === 4) {
      match.warningFlags = addWarningFlag(
        match.warningFlags,
        MatchWarningFlags.LowGameCount
      );
    }

    return MatchRejectionReason.None;
  }

  private checkNamePrefix(
    match: AutomationMatch,
    tournament: AutomationTournament
  ): MatchRejectionReason {
    if (
      match.name.toLowerCase().startsWith(tournament.abbreviation.toLowerCase())
    ) {
      return MatchRejectionReason.None;
    }

    this.logger?.trace('Match automation check: name prefix mismatch', {
      matchId: match.id,
      matchName: match.name,
      abbreviation: tournament.abbreviation,
    });

    return MatchRejectionReason.NamePrefixMismatch;
  }

  private applyBeatmapWarning(match: AutomationMatch) {
    const unpooledBeatmapIds = new Set<number>();

    for (const game of match.games) {
      if (
        (game.rejectionReason & GameRejectionReason.BeatmapNotPooled) ===
          GameRejectionReason.BeatmapNotPooled &&
        game.beatmap
      ) {
        unpooledBeatmapIds.add(game.beatmap.osuId);
      }
    }

    if (unpooledBeatmapIds.size > 2) {
      match.warningFlags = addWarningFlag(
        match.warningFlags,
        MatchWarningFlags.UnexpectedBeatmapsFound
      );
    }
  }

  private applyNameFormatWarning(match: AutomationMatch) {
    const matchesPattern = MATCH_NAME_PATTERNS.some((pattern) =>
      pattern.test(match.name)
    );

    if (!matchesPattern) {
      match.warningFlags = addWarningFlag(
        match.warningFlags,
        MatchWarningFlags.UnexpectedNameFormat
      );
    }
  }

  private checkRosterIntegrity(match: AutomationMatch, lobbySize: number) {
    const validGames = match.games.filter((game) =>
      isPreVerifiedOrVerified(game.verificationStatus)
    );

    const games = validGames.map((game) => ({
      teamType: game.teamType,
      scores: countValidScores(game.scores),
    }));
    if (match.rosterResolution && lobbySize === 1) {
      return confirmedRosters(lobbySize, games, match.rosterResolution)
        ? MatchRejectionReason.None
        : MatchRejectionReason.FailedTeamVsConversion;
    }
    if (resolveDuel(lobbySize, games)) return MatchRejectionReason.None;
    // A previous verification locks the game. An undecided match must
    // still stop if that game introduces a different opponent.
    if (
      lobbySize === 1 &&
      validGames.some((g) => g.teamType === TeamType.HeadToHead)
    ) {
      return MatchRejectionReason.FailedTeamVsConversion;
    }
    const rosters = ensureMatchRosters({ ...match, games: validGames });

    if (rosterOverlaps(rosters)) {
      match.warningFlags = addWarningFlag(
        match.warningFlags,
        MatchWarningFlags.OverlappingRosters
      );
    }
    return MatchRejectionReason.None;
  }
}

export const MATCH_NAME_PATTERNS = [/^.*(\(.+\)\s*vs\.?\s*\(.+\)).*$/i];
