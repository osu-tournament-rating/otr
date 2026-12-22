import { clearCorrections } from '../shared/corrections';
import { ORPCError } from '@orpc/server';
import { eq, sql } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { withAdminEdit, withAuditUserId } from '@otr/core/db';
import { enqueueJob, JobQueue } from '@otr/core/jobs';
import { Team, TeamType, VerificationStatus } from '@otr/core/osu';
import {
  GameScoreAdminDeleteInputSchema,
  GameScoreAdminMutationResponseSchema,
  GameScoreAdminSwapTeamInputSchema,
  GameScoreAdminSwapTeamResponseSchema,
  GameScoreAdminUpdateInputSchema,
  type GameScoreAdminSwapTeamInput,
  type GameScoreAdminUpdateInput,
} from '@/lib/orpc/schema/match';
import type { DatabaseClient } from '@/lib/db';

import { adminMutationProcedure } from '../base';
import { getCorrelationId } from '../logging/helpers';
import { ensureAdminSession } from '../shared/adminGuard';

const NOW = sql`CURRENT_TIMESTAMP`;

export interface UpdateScoreAdminArgs {
  input: GameScoreAdminUpdateInput;
  context: {
    db: DatabaseClient;
    session: {
      dbUser?: {
        id: number;
        scopes?: string[] | null;
      } | null;
    } | null;
  };
}

export async function updateScoreAdminHandler({
  input,
  context,
}: UpdateScoreAdminArgs) {
  const { adminUserId } = ensureAdminSession(context.session);

  await context.db.transaction((tx) =>
    withAdminEdit(tx, adminUserId, 'game_scores', input.id, async () => {
      const existing = await tx.query.gameScores.findFirst({
        columns: { id: true, mods: true },
        where: eq(schema.gameScores.id, input.id),
      });

      if (!existing) {
        throw new ORPCError('NOT_FOUND', {
          message: 'Score not found',
        });
      }

      await clearCorrections(tx, 'game_scores', input);
      await tx
        .update(schema.gameScores)
        .set({
          scoreOverride: input.scoreOverride,
          placement: input.placement,
          maxCombo: input.maxCombo,
          accuracy: input.accuracy,
          statGreat: input.statGreat,
          statOk: input.statOk,
          statMeh: input.statMeh,
          statMiss: input.statMiss,
          statGood: input.statGood,
          statPerfect: input.statPerfect,
          grade: input.grade,
          mods: input.mods,
          // The site shows lazer mods over the flags, so edited flags replace
          // them. A field the admin did not edit is not sent, and stays as stored.
          ...(input.mods !== undefined &&
            input.mods !== existing.mods && { lazerMods: null }),
          team: input.team,
          ruleset: input.ruleset,
          verificationStatus: input.verificationStatus,
          rejectionReason: input.rejectionReason,
          updated: NOW,
        })
        .where(eq(schema.gameScores.id, input.id));
    })
  );

  return { success: true } as const;
}

export const updateScoreAdmin = adminMutationProcedure
  .input(GameScoreAdminUpdateInputSchema)
  .output(GameScoreAdminMutationResponseSchema)
  .route({
    summary: 'Update game score',
    tags: ['admin'],
    method: 'PATCH',
    path: '/scores/{id}',
  })
  .handler(({ input, context }) => updateScoreAdminHandler({ input, context }));

/**
 * Moves a Team Vs score between red and blue. `withAdminEdit` records it as
 * the admin's correction, so a refetch from osu! keeps it. Teams decide who
 * won, so the same transaction queues the job that recalculates the result,
 * as saving a roster does.
 */
export async function swapScoreTeamAdminHandler({
  input,
  context,
}: {
  input: GameScoreAdminSwapTeamInput;
  context: UpdateScoreAdminArgs['context'];
}) {
  const { adminUserId } = ensureAdminSession(context.session);
  const team = input.from === Team.Red ? Team.Blue : Team.Red;

  return context.db.transaction(async (tx) => {
    const [score] = await tx
      .select({
        team: schema.gameScores.team,
        teamType: schema.games.teamType,
        matchStatus: schema.matches.verificationStatus,
        tournamentId: schema.tournaments.id,
        tournamentStatus: schema.tournaments.verificationStatus,
      })
      .from(schema.gameScores)
      .innerJoin(schema.games, eq(schema.games.id, schema.gameScores.gameId))
      .innerJoin(schema.matches, eq(schema.matches.id, schema.games.matchId))
      .innerJoin(
        schema.tournaments,
        eq(schema.tournaments.id, schema.matches.tournamentId)
      )
      .where(eq(schema.gameScores.id, input.id))
      .for('update', { of: schema.gameScores });

    if (!score) {
      throw new ORPCError('NOT_FOUND', { message: 'Score not found' });
    }
    if (score.teamType !== TeamType.TeamVs) {
      throw new ORPCError('BAD_REQUEST', {
        message: 'Only scores in Team Vs games have a team color to swap.',
      });
    }
    if (score.team !== input.from) {
      throw new ORPCError('CONFLICT', {
        message:
          "This score's team changed after the page loaded. Check it and try again.",
      });
    }

    await withAdminEdit(tx, adminUserId, 'game_scores', input.id, () =>
      tx
        .update(schema.gameScores)
        .set({ team, updated: NOW })
        .where(eq(schema.gameScores.id, input.id))
    );

    const { tournamentId } = score;
    const statuses = [score.matchStatus, score.tournamentStatus];
    if (statuses.includes(VerificationStatus.Rejected)) {
      return { team, queued: null };
    }

    const job = {
      tournamentId,
      requestedByUserId: adminUserId,
      explicit: true,
      correlationId: getCorrelationId(context),
    };
    if (statuses.every((status) => status === VerificationStatus.Verified)) {
      await enqueueJob(tx, JobQueue.TournamentStats, {
        ...job,
        payload: { tournamentId },
      });
      return { team, queued: 'stats' as const };
    }
    await enqueueJob(tx, JobQueue.TournamentChecks, {
      ...job,
      payload: { tournamentId, overrideVerifiedState: false },
    });
    return { team, queued: 'checks' as const };
  });
}

export const swapScoreTeamAdmin = adminMutationProcedure
  .input(GameScoreAdminSwapTeamInputSchema)
  .output(GameScoreAdminSwapTeamResponseSchema)
  .route({
    summary: "Swap a score's team",
    tags: ['admin'],
    method: 'POST',
    path: '/scores/{id}:swap-team',
  })
  .handler(({ input, context }) =>
    swapScoreTeamAdminHandler({ input, context })
  );

export const deleteScoreAdmin = adminMutationProcedure
  .input(GameScoreAdminDeleteInputSchema)
  .output(GameScoreAdminMutationResponseSchema)
  .route({
    summary: 'Delete game score',
    tags: ['admin'],
    method: 'DELETE',
    path: '/scores/{id}',
  })
  .handler(async ({ input, context }) => {
    const { adminUserId } = ensureAdminSession(context.session);

    const deleted = await context.db.transaction((tx) =>
      withAuditUserId(tx, adminUserId, () =>
        tx
          .delete(schema.gameScores)
          .where(eq(schema.gameScores.id, input.id))
          .returning({ id: schema.gameScores.id })
      )
    );

    if (deleted.length === 0) {
      throw new ORPCError('NOT_FOUND', {
        message: 'Score not found',
      });
    }

    return { success: true } as const;
  });
