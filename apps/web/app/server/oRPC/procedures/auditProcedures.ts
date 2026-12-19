import {
  AuditEntityNameInputSchema,
  AuditEntityNameResponseSchema,
  EntityAuditInputSchema,
  EntityTimelineResponseSchema,
  EventFeedInputSchema,
  EventFeedResponseSchema,
  EventDetailsInputSchema,
  EventDetailsResponseSchema,
} from '@/lib/orpc/schema/audit';

import { publicProcedure } from './base';
import { resolveEntityNames } from './audit/helpers';
import { getTimeline } from './audit/timeline';
import { getEventFeed } from './audit/feed';
import { getAuditEventDetails } from './audit/eventDetails';

export const getEntityAuditTimeline = publicProcedure
  .input(EntityAuditInputSchema)
  .output(EntityTimelineResponseSchema)
  .route({
    summary: 'Get audit timeline for a specific entity',
    description: [
      'Returns the full audit history and admin notes for a single entity, sorted in reverse chronological order.',
      '',
      '**Entity types** (`entityType` parameter):',
      '- `0` — Tournament',
      '- `1` — Match',
      '- `2` — Game',
      '- `3` — Score',
      '',
      'Each timeline item is either an `audit` entry (a recorded change) or a `note` (an admin comment).',
      'Audit entries that were part of a bulk cascade operation include a `cascadeContext` object describing',
      'the top-level entity that triggered the change and a human-readable child summary (e.g. "also affected 85 of 118 matches").',
      '',
      'Creations were not audited before October 2025. For a tournament with no audit entry for its creation,',
      '`unauditedSubmission` carries its submission time and submitter from the tournament itself; otherwise it is null.',
      '',
      '**Pagination** — offset-based with `page` and `pageSize` parameters.',
      'The response includes `page`, `pageSize`, `pages` (total page count), and `total` (total item count).',
      '',
      '**Examples**',
      '```',
      'GET /audit/timeline?entityType=0&entityId=42',
      'GET /audit/timeline?entityType=1&entityId=100&pageSize=25',
      'GET /audit/timeline?entityType=0&entityId=42&page=2&pageSize=50',
      '```',
    ].join('\n'),
    tags: ['public'],
    method: 'GET',
    path: '/audit/timeline',
  })
  .handler(({ input, context }) => getTimeline(context.db, input));

export const getAuditEventFeed = publicProcedure
  .input(EventFeedInputSchema)
  .output(EventFeedResponseSchema)
  .route({
    summary: 'Get audit event feed (grouped by transaction)',
    tags: ['audit'],
    method: 'GET',
    path: '/audit/events',
  })
  .handler(({ input, context }) => getEventFeed(context.db, input));

export const getEventDetails = publicProcedure
  .input(EventDetailsInputSchema)
  .output(EventDetailsResponseSchema)
  .route({
    summary: 'Get individual entries for an audit event',
    tags: ['audit'],
    method: 'GET',
    path: '/audit/event-details',
  })
  .handler(({ input, context }) => getAuditEventDetails(context.db, input));

export const getAuditEntityName = publicProcedure
  .input(AuditEntityNameInputSchema)
  .output(AuditEntityNameResponseSchema)
  .route({
    summary: 'Get the name of an audited entity, including a deleted match',
    tags: ['audit'],
    method: 'GET',
    path: '/audit/entity-name',
  })
  .handler(async ({ input, context }) => {
    const { entityType, entityId } = input;
    const names = await resolveEntityNames(context.db, entityType, [entityId]);
    return { entityName: names.get(entityId) ?? null };
  });
