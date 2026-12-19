import { ORPCError } from '@orpc/server';
import { z } from 'zod';

import { logger } from '@/lib/logger';
import {
  BeatmapStatsResponseSchema,
  type BeatmapStatsResponse,
} from '@/lib/orpc/schema/beatmapStats';

import { publicProcedure } from './base';
import { getBeatmapCloseness } from './beatmaps/stats/closeness';
import { getScoreDistributions } from './beatmaps/stats/distributions';
import { beatmapFilters } from './beatmaps/stats/filters';
import { getBeatmapMetadata } from './beatmaps/stats/metadata';
import { getBeatmapPerformance } from './beatmaps/stats/performance';
import { getBeatmapUsage } from './beatmaps/stats/usage';
import { KeyTypeSchema, resolveBeatmapId } from './shared/keyType';

export const getBeatmapStats = publicProcedure
  .input(
    z.object({
      id: z.number().int().positive(),
      keyType: KeyTypeSchema,
    })
  )
  .output(BeatmapStatsResponseSchema)
  .route({
    summary: 'Get beatmap statistics',
    description:
      'Fetch beatmap statistics by ID.\n\n' +
      '**Examples:**\n' +
      '- By o!TR ID: `GET /beatmaps/123/stats`\n' +
      '- By osu! ID: `GET /beatmaps/4504101/stats?keyType=osu`',
    tags: ['public'],
    method: 'GET',
    path: '/beatmaps/{id}/stats',
  })
  .handler(async ({ input, context }) => {
    try {
      const { db } = context;
      const beatmapId = await resolveBeatmapId(db, input.id, input.keyType);
      const filters = beatmapFilters(beatmapId);
      const [metadata, usage, performance, distributions, closeness] =
        await Promise.all([
          getBeatmapMetadata(db, beatmapId),
          getBeatmapUsage(db, filters),
          getBeatmapPerformance(db, filters),
          getScoreDistributions(db, filters),
          getBeatmapCloseness(db, filters),
        ]);

      const response: BeatmapStatsResponse = {
        ...metadata,
        ...usage,
        ...performance,
        ...distributions,
        closeness,
      };
      return BeatmapStatsResponseSchema.parse(response);
    } catch (error) {
      if (error instanceof ORPCError) {
        throw error;
      }

      logger.error('beatmaps.stats failed', { error });

      throw new ORPCError('INTERNAL_SERVER_ERROR', {
        message: 'Failed to load beatmap statistics',
      });
    }
  });
