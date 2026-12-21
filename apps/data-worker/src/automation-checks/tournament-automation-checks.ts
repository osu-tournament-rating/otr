import { TournamentRejectionReason } from '@otr/core/osu';

import type { AutomationTournament } from './types';
import { isPreVerifiedOrVerified } from './utils';

export interface TournamentAutomationChecksOptions {
  logger?: {
    trace(message: string, context?: Record<string, unknown>): void;
  };
}

export class TournamentAutomationChecks {
  private readonly logger?: TournamentAutomationChecksOptions['logger'];

  constructor(options: TournamentAutomationChecksOptions = {}) {
    this.logger = options.logger;
  }

  process(tournament: AutomationTournament): TournamentRejectionReason {
    const hasPassingMatch = tournament.matches.some(
      (match) =>
        match.games.length > 0 &&
        isPreVerifiedOrVerified(match.verificationStatus)
    );
    if (hasPassingMatch) return TournamentRejectionReason.None;

    this.logger?.trace('Tournament automation: no passing matches with games', {
      tournamentId: tournament.id,
    });
    return TournamentRejectionReason.NoVerifiedMatches;
  }
}
