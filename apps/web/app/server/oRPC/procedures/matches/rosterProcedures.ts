import { z } from 'zod';
import { adminMutationProcedure, adminProcedure } from '../base';
import {
  readRoster,
  rosterIssues,
  saveRoster,
  tournamentRosters,
  saveRosterLimit,
} from './rosterResolution';
import { ensureAdminSession } from '../shared/adminGuard';

const id = z.number().int().positive();
const side = z.array(id).min(1);
export const rosterReview = adminProcedure
  .input(z.object({ matchId: id }))
  .handler(({ context, input }) => {
    ensureAdminSession(context.session);
    return readRoster(context.db, input.matchId);
  });
export const resolveRoster = adminMutationProcedure
  .input(
    z.object({
      matchId: id,
      revision: z.string().length(64),
      sides: z.tuple([side, side]).nullable(),
    })
  )
  .output(z.object({ changed: z.boolean() }))
  .handler(({ context, input }) => saveRoster(context, input));
export const listRosterIssues = adminProcedure
  .input(z.object({ tournamentIds: z.array(id).max(100).optional() }))
  .handler(({ context, input }) => {
    ensureAdminSession(context.session);
    return rosterIssues(context.db, input.tournamentIds);
  });

export const getTournamentRosters = adminProcedure
  .input(z.object({ tournamentId: id }))
  .handler(({ context, input }) => {
    ensureAdminSession(context.session);
    return tournamentRosters(context.db, input.tournamentId);
  });
export const updateRosterLimit = adminMutationProcedure
  .input(
    z.object({
      tournamentId: id,
      revision: z.string().length(64),
      maximum: id.max(2147483647).nullable(),
    })
  )
  .output(z.object({ changed: z.boolean() }))
  .handler(({ context, input }) => saveRosterLimit(context, input));
