import type { DatabaseClient } from '../db';
import type { Logger } from '../logging/logger';
import {
  GameAutomationChecks,
  MatchAutomationChecks,
  ScoreAutomationChecks,
  TournamentAutomationCheckService,
  TournamentAutomationCheckWorker,
  TournamentAutomationChecks,
} from './index';

/** Both entry points must run the same tournament checks. */
export function createAutomationWorker(
  db: DatabaseClient,
  logger: Logger,
  maintenanceWindowEnabled: boolean
) {
  const service = new TournamentAutomationCheckService({
    db,
    logger,
    tournamentChecks: new TournamentAutomationChecks(),
    matchChecks: new MatchAutomationChecks(),
    gameChecks: new GameAutomationChecks(),
    scoreChecks: new ScoreAutomationChecks(),
  });
  return new TournamentAutomationCheckWorker({
    service,
    logger,
    maintenanceWindowEnabled,
  });
}
