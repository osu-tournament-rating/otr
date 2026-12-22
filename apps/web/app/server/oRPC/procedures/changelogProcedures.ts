import { ORPCError } from '@orpc/server';

import { createChangelogSource } from '@/lib/changelog/releases';
import { logger } from '@/lib/logger';
import { ChangelogSchema } from '@/lib/orpc/schema/changelog';

import { publicProcedure } from './base';

const readChangelog = createChangelogSource({
  fetch: (url, init) => fetch(url, init),
  onError: (error) =>
    logger.warn('Could not read releases from GitHub', { error }),
});

export const getChangelog = publicProcedure
  .output(ChangelogSchema)
  .route({
    summary: 'Release notes by day',
    method: 'GET',
    path: '/changelog',
  })
  .handler(async () => {
    try {
      return await readChangelog();
    } catch {
      throw new ORPCError('SERVICE_UNAVAILABLE', {
        message: 'The changelog could not be loaded from GitHub',
      });
    }
  });
