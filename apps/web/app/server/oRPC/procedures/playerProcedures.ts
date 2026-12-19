import { ORPCError } from '@orpc/server';
import { eq, getTableColumns } from 'drizzle-orm';
import { z } from 'zod';

import * as schema from '@otr/core/db/schema';
import {
  PlayerBeatmapsRequestSchema,
  PlayerBeatmapsResponseSchema,
} from '@/lib/orpc/schema/playerBeatmaps';
import { PlayerStatsSchema } from '@/lib/orpc/schema/playerStats';
import {
  PlayerTournamentHistoryItemSchema,
  PlayerTournamentListItemSchema,
} from '@/lib/orpc/schema/tournament';
import { PlayerDetailSchema } from '@/lib/orpc/schema/player';

import { publicProcedure } from './base';
import { defaultRulesetSql } from './shared/defaultRuleset';
import {
  KeyTypeSchema,
  playerIdErrors,
  resolvePlayerId,
} from './shared/keyType';
import {
  listPlayerStatsTournaments,
  listPlayerTournamentHistory,
} from './players/tournamentHistory';
import { listPlayerBeatmaps } from './players/beatmaps';
import { loadPlayerStats } from './players/stats';

export {
  listPlayerStatsTournaments,
  listPlayerTournamentHistory,
  listPlayerTournamentsWithoutStats,
  mergePlayerTournamentHistory,
  UNVERIFIED_HISTORY_MIN_SCORE,
} from './players/tournamentHistory';

export type { PlayerHistoryFilters as PlayerTournamentFilters } from './players/dates';

export const getPlayer = publicProcedure
  .input(
    z.object({
      id: z.union([z.number().int().positive(), z.string().min(1)]),
      keyType: KeyTypeSchema,
    })
  )
  .output(PlayerDetailSchema)
  .errors(playerIdErrors)
  .route({
    summary: 'Get player details',
    description:
      'Fetch player information by ID.\n\n' +
      '**Examples:**\n' +
      '- By o!TR ID: `GET /players/123`\n' +
      '- By osu! ID: `GET /players/4504101?keyType=osu`\n' +
      '- By username: `GET /players/Stage?keyType=username`',
    tags: ['public'],
    method: 'GET',
    path: '/players/{id}',
  })
  .handler(async ({ input, context }) => {
    const playerId = await resolvePlayerId(context.db, input.id, input.keyType);

    const player = await context.db
      .select({
        ...getTableColumns(schema.players),
        defaultRuleset: defaultRulesetSql(schema.players.id),
      })
      .from(schema.players)
      .where(eq(schema.players.id, playerId))
      .limit(1);

    if (!player[0]) {
      throw new ORPCError('NOT_FOUND', {
        message: 'Player not found',
      });
    }

    return PlayerDetailSchema.parse(player[0]);
  });

const PlayerHistoryInputSchema = z.object({
  id: z.union([z.number().int().positive(), z.string().min(1)]),
  keyType: KeyTypeSchema,
  ruleset: z.number().int().optional(),
  dateMin: z.string().optional(),
  dateMax: z.string().optional(),
});

export const getPlayerTournaments = publicProcedure
  .input(PlayerHistoryInputSchema)
  .output(PlayerTournamentListItemSchema.array())
  .errors(playerIdErrors)
  .route({
    summary: 'List player tournaments',
    description:
      'List tournaments a player has participated in. With `dateMin` or `dateMax`, list those the player played a match in during that range, the matches player stats count for it.\n\n' +
      '**Examples:**\n' +
      '- By o!TR ID: `GET /players/123/tournaments`\n' +
      '- By osu! ID: `GET /players/4504101/tournaments?keyType=osu`\n' +
      '- By username: `GET /players/Stage/tournaments?keyType=username`',
    tags: ['public'],
    method: 'GET',
    path: '/players/{id}/tournaments',
  })
  .handler(async ({ input, context }) => {
    const playerId = await resolvePlayerId(context.db, input.id, input.keyType);

    return listPlayerStatsTournaments(context.db, playerId, input);
  });

/**
 * The profile's tournament history: the tournaments the player has stats
 * for, with their record, and those they played in without stats (see
 * `listPlayerTournamentsWithoutStats`), as one list. Not in the public API,
 * whose list stays the tournaments with stats; the score rule is the site's
 * own heuristic, not data a client should build on.
 */
export const getPlayerTournamentHistory = publicProcedure
  .input(PlayerHistoryInputSchema)
  .output(PlayerTournamentHistoryItemSchema.array())
  .errors(playerIdErrors)
  .route({
    summary: "List a player's tournament history for the profile",
    tags: ['players'],
    method: 'GET',
    path: '/players/{id}/tournament-history',
  })
  .handler(async ({ input, context }) => {
    const playerId = await resolvePlayerId(context.db, input.id, input.keyType);

    return listPlayerTournamentHistory(context.db, playerId, input);
  });

export const getPlayerBeatmaps = publicProcedure
  .input(PlayerBeatmapsRequestSchema)
  .output(PlayerBeatmapsResponseSchema)
  .errors(playerIdErrors)
  .route({
    summary: 'List player beatmaps',
    description:
      'List beatmaps created by a player.\n\n' +
      '**Examples:**\n' +
      '- By o!TR ID: `GET /players/123/beatmaps`\n' +
      '- By osu! ID: `GET /players/4504101/beatmaps?keyType=osu`\n' +
      '- By username: `GET /players/Stage/beatmaps?keyType=username`',
    tags: ['public'],
    method: 'GET',
    path: '/players/{id}/beatmaps',
  })
  .handler(async ({ input, context }) => {
    const playerId = await resolvePlayerId(context.db, input.id, input.keyType);

    return listPlayerBeatmaps(context.db, playerId, input);
  });

export const getPlayerStats = publicProcedure
  .input(PlayerHistoryInputSchema)
  .output(PlayerStatsSchema)
  .errors(playerIdErrors)
  .route({
    summary: 'Get player stats',
    description:
      'Fetch comprehensive player statistics including ratings, match history, and mod usage.\n\n' +
      '**Examples:**\n' +
      '- By o!TR ID: `GET /players/123/stats`\n' +
      '- By osu! ID: `GET /players/4504101/stats?keyType=osu`\n' +
      '- By username: `GET /players/Stage/stats?keyType=username`',
    tags: ['public'],
    method: 'GET',
    path: '/players/{id}/stats',
  })
  .handler(async ({ input, context }) => {
    const playerId = await resolvePlayerId(context.db, input.id, input.keyType);

    return loadPlayerStats(context.db, playerId, input);
  });
