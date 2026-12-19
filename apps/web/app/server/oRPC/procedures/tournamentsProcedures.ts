import { ORPCError } from '@orpc/server';
import { count, eq } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import {
  TournamentDetailSchema,
  TournamentListPageResponseSchema,
  TournamentListRequestSchema,
  TournamentListResponseSchema,
  TournamentIdInputSchema,
} from '@/lib/orpc/schema/tournament';
import { logger } from '@/lib/logger';

import { fetchAdminNotes } from './shared/adminNotes';
import { publicProcedure, withSearchRateLimit } from './base';
import {
  tournamentPendingRatingSql,
  reviewerUsernameSql,
} from './shared/verificationDetails';
import {
  buildTournamentListQuery,
  fetchTournamentListItems,
  resolveTournamentListPaging,
} from './tournaments/list';
import { getTournamentPool } from './tournaments/pool';
import { getTournamentMatches } from './tournaments/matches';
import { getTournamentPlayerStats } from './tournaments/playerStats';

export { buildTournamentListQuery };

export const listTournaments = publicProcedure
  .input(TournamentListRequestSchema)
  .use(withSearchRateLimit, (input) => input.searchQuery)
  .output(TournamentListResponseSchema)
  .route({
    summary: 'List tournaments',
    tags: ['public'],
    method: 'GET',
    path: '/tournaments',
  })
  .handler(async ({ input, context }) => {
    try {
      const { pageSize, offset } = resolveTournamentListPaging(input);
      const { whereClause, orderBy } = buildTournamentListQuery(input);

      return await fetchTournamentListItems(context.db, {
        whereClause,
        orderBy,
        limit: pageSize,
        offset,
      });
    } catch (error) {
      logger.error('tournaments.list failed', { error });

      throw new ORPCError('INTERNAL_SERVER_ERROR', {
        message:
          error instanceof Error ? error.message : 'Failed to load tournaments',
      });
    }
  });

/**
 * The site's numbered tournament list: the same filters, sort and pages as
 * `listTournaments`, plus the total the filters match. Not in the public API,
 * whose list response stays a bare array.
 */
export const listTournamentsPage = publicProcedure
  .input(TournamentListRequestSchema)
  .use(withSearchRateLimit, (input) => input.searchQuery)
  .output(TournamentListPageResponseSchema)
  .route({
    summary: 'List one numbered page of tournaments with the total count',
    tags: ['tournaments'],
    method: 'GET',
    path: '/tournaments/list-page',
  })
  .handler(async ({ input, context }) => {
    try {
      const { page, pageSize, offset } = resolveTournamentListPaging(input);
      const { whereClause, orderBy } = buildTournamentListQuery(input);

      const [items, countRows] = await Promise.all([
        fetchTournamentListItems(context.db, {
          whereClause,
          orderBy,
          limit: pageSize,
          offset,
        }),
        context.db
          .select({ count: count() })
          .from(schema.tournaments)
          .where(whereClause),
      ]);

      const totalCount = Number(countRows[0]?.count ?? 0);

      return {
        items,
        totalCount,
        page,
        pageSize,
        totalPages: Math.ceil(totalCount / pageSize),
      };
    } catch (error) {
      logger.error('tournaments.listPage failed', { error });

      throw new ORPCError('INTERNAL_SERVER_ERROR', {
        message: 'Failed to load tournaments',
      });
    }
  });

export const getTournament = publicProcedure
  .input(TournamentIdInputSchema)
  .output(TournamentDetailSchema)
  .route({
    summary: 'Get tournament details',
    tags: ['public'],
    method: 'GET',
    path: '/tournaments/{id}',
  })
  .handler(async ({ input, context }) => {
    try {
      const { db } = context;
      const [tournament] = await db
        .select({
          id: schema.tournaments.id,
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
          submittedByUserId: schema.tournaments.submittedByUserId,
          verifiedByUserId: schema.tournaments.verifiedByUserId,
          submittedByUsername: reviewerUsernameSql(
            schema.tournaments.submittedByUserId
          ),
          verifiedByUsername: reviewerUsernameSql(
            schema.tournaments.verifiedByUserId
          ),
          pendingRating: tournamentPendingRatingSql(schema.tournaments),
        })
        .from(schema.tournaments)
        .where(eq(schema.tournaments.id, input.id))
        .limit(1);
      if (!tournament) {
        throw new ORPCError('NOT_FOUND', {
          message: 'Tournament not found',
        });
      }

      // Keep the detail reads sequential so large pools use one connection at a time.
      const pooledBeatmaps = await getTournamentPool(
        db,
        tournament.id,
        tournament.ruleset
      );
      const matches = await getTournamentMatches(db, tournament.id);
      const adminNotes = await fetchAdminNotes(
        db,
        schema.tournamentAdminNotes,
        tournament.id
      );
      const playerTournamentStats = await getTournamentPlayerStats(
        db,
        tournament.id
      );

      return TournamentDetailSchema.parse({
        ...tournament,
        matches,
        adminNotes,
        playerTournamentStats,
        pooledBeatmaps,
      });
    } catch (error) {
      if (error instanceof ORPCError) {
        throw error;
      }

      logger.error('tournaments.get failed', { error });

      throw new ORPCError('INTERNAL_SERVER_ERROR', {
        message:
          error instanceof Error
            ? error.message
            : 'Failed to load tournament details',
      });
    }
  });
