import { expect, it } from 'bun:test';
import {
  AuditActionType,
  AuditEntityType,
  VerificationStatus,
} from '@otr/core/osu';

import { summarizeCascade } from '../cascades';
import { paginateEvents } from '../feed';
import { decodeEventFeedCursor } from '../helpers';

const created = '2026-01-01T00:00:00.000Z';
const changes = {
  verification_status: {
    originalValue: VerificationStatus.None,
    newValue: VerificationStatus.Rejected,
  },
};

it('paginates whole events when two events share a timestamp', () => {
  const row = {
    event_key: 'event:9',
    event_id: '9',
    event_created: created,
    created,
    action_user_id: 42,
    entity_type: AuditEntityType.Match,
    parent_entity_id: 12,
    sample_entity_id: 13,
    count: 1,
    entry_count: 1,
    action_types: [AuditActionType.Updated],
    sample_changes: changes,
    changed_fields: ['verification_status'],
    verification_status_counts: ['3:1'],
  };
  const page = paginateEvents(
    [
      row,
      {
        ...row,
        entity_type: AuditEntityType.Game,
        count: 4,
        entry_count: 4,
        sample_entity_id: 14,
        verification_status_counts: ['3:4'],
      },
      { ...row, event_key: 'event:8', event_id: '8', sample_entity_id: 15 },
    ],
    1
  );
  expect(page.assembledEvents).toHaveLength(1);
  expect(page.assembledEvents[0]).toMatchObject({
    eventId: 9,
    childAffectedCount: 4,
    isCascade: true,
  });
  expect(page.hasMore).toBe(true);
  expect(decodeEventFeedCursor(page.nextCursor!)).toEqual({
    created,
    eventKey: 'event:9',
  });
});

it('groups a rejection spanning several matches under their tournament', () => {
  const match = {
    entity_type: AuditEntityType.Match,
    cnt: 2,
    sample_id: 13,
    sample_changes: changes,
    action_types: [AuditActionType.Updated],
    verification_status_counts: ['3:2'],
  };
  const game = {
    ...match,
    entity_type: AuditEntityType.Game,
    cnt: 6,
    sample_id: 14,
    verification_status_counts: ['3:6'],
  };
  const summary = summarizeCascade(
    'event:9',
    {
      eventId: 9,
      actionUserId: 42,
      actionType: AuditActionType.Updated,
      created,
    },
    12,
    [game, match]
  );
  expect(summary).toMatchObject({
    topEntityType: AuditEntityType.Tournament,
    topEntityId: 12,
    action: 'rejection',
    childType: AuditEntityType.Match,
    childAffectedCount: 2,
  });
  expect(summary?.descendantCounts.map((row) => row.count)).toEqual([2, 6]);
});
