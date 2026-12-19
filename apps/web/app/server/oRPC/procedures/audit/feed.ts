import type { z } from 'zod';

import { AuditEntityType, AuditActionType } from '@otr/core/osu';
import { EventFeedInputSchema, type AuditEvent } from '@/lib/orpc/schema/audit';
import type { DatabaseClient } from '@/lib/db';

import {
  assembleEvents,
  countChildLevels,
  getCascadeCountParent,
  buildReferencedUsers,
  extractUserIdsFromChanges,
  resolveEntityNamesBatched,
  resolveUserIds,
  resolveTournamentNames,
  encodeEventFeedCursor,
  type ReferencedUser,
  type GroupedAuditRow,
} from './helpers';
import { queryEventFeed, type GroupedEventRow } from './feedQuery';

export function paginateEvents(rows: GroupedEventRow[], limit: number) {
  const pagedEventKeys = [...new Set(rows.map((row) => row.event_key))];
  const hasMore = pagedEventKeys.length > limit;
  const selectedEventKeys = pagedEventKeys.slice(0, limit);
  const selectedEventKeySet = new Set(selectedEventKeys);
  const trimmedRows = rows.filter((row) =>
    selectedEventKeySet.has(row.event_key)
  );

  const groupedRows: GroupedAuditRow[] = trimmedRows.map((row) => ({
    eventKey: row.event_key,
    eventId: row.event_id === null ? null : Number(row.event_id),
    actionUserId: row.action_user_id,
    created: row.created,
    actionTypes: row.action_types as AuditActionType[],
    entityType: row.entity_type as AuditEntityType,
    parentEntityId: row.parent_entity_id,
    entryCount: row.count,
    auditEntryCount: row.entry_count,
    verificationStatusCounts: row.verification_status_counts ?? [],
    changedFields: row.changed_fields ?? [],
    sampleChanges: row.sample_changes as Record<string, unknown> | null,
    sampleEntityId: row.sample_entity_id,
  }));

  // Only safe once every row belonging to the selected events is loaded
  const assembledEvents = assembleEvents(groupedRows);
  const lastEventKey = selectedEventKeys[selectedEventKeys.length - 1];
  const lastEventRow = lastEventKey
    ? trimmedRows.find((row) => row.event_key === lastEventKey)
    : undefined;
  const nextCursor =
    hasMore && lastEventKey && lastEventRow
      ? encodeEventFeedCursor({
          created: lastEventRow.event_created,
          eventKey: lastEventKey,
        })
      : null;

  return { assembledEvents, nextCursor, hasMore };
}

export async function getEventFeed(
  db: DatabaseClient,
  input: z.infer<typeof EventFeedInputSchema>
) {
  const rows = await queryEventFeed(db, input);
  const { assembledEvents, nextCursor, hasMore } = paginateEvents(
    rows,
    input.limit
  );
  if (!assembledEvents.length) return { events: [], nextCursor, hasMore };
  const actionUserIds = [
    ...new Set(
      assembledEvents
        .map((e) => e.actionUserId)
        .filter((id): id is number => id !== null)
    ),
  ];
  const userMap =
    actionUserIds.length > 0
      ? await resolveUserIds(db, actionUserIds)
      : new Map<number, ReferencedUser>();

  const parentTournamentIds = [
    ...new Set(
      assembledEvents
        .map((e) => e.parentEntityId)
        .filter((id): id is number => id !== null)
    ),
  ];
  const tournamentNameMap =
    parentTournamentIds.length > 0
      ? await resolveTournamentNames(db, parentTournamentIds)
      : new Map<number, string>();

  const entityNameMaps = await resolveEntityNamesBatched(
    db,
    assembledEvents.map((e) => ({
      entityType: e.topEntityType,
      entityId: e.topEntityId,
    }))
  );

  const cascadeCountParents = new Map<
    string,
    { entityType: AuditEntityType; entityId: number }
  >();
  for (const event of assembledEvents) {
    if (
      !event.isCascade ||
      event.childEntityType === null ||
      event.childAffectedCount === 0
    )
      continue;
    const countParent = getCascadeCountParent(
      event.topEntityType,
      event.topEntityId,
      event.topEntityCount,
      event.countParentEntityId
    );
    if (countParent !== null) {
      cascadeCountParents.set(event.eventKey, countParent);
    }
  }

  const childTotal = await countChildLevels(
    db,
    assembledEvents.flatMap((event) => {
      const countParent = cascadeCountParents.get(event.eventKey);
      if (countParent === undefined || event.childEntityType === null) {
        return [];
      }
      return [
        {
          parentType: countParent.entityType,
          parentId: countParent.entityId,
          childType: event.childEntityType,
        },
      ];
    })
  );

  const allRefUserIds: number[] = [];
  for (const event of assembledEvents) {
    if (event.sampleChanges) {
      const ids = extractUserIdsFromChanges(
        event.sampleChanges as Record<
          string,
          { originalValue?: unknown; newValue?: unknown }
        >
      );
      allRefUserIds.push(...ids);
    }
  }
  const refUserMap = await resolveUserIds(db, allRefUserIds);

  const events: AuditEvent[] = assembledEvents.map((event) => {
    const actionUser = event.actionUserId
      ? (userMap.get(event.actionUserId) ?? null)
      : null;

    const topEntityNameMap = entityNameMaps.get(event.topEntityType);
    const topEntityName = topEntityNameMap?.get(event.topEntityId) ?? null;

    let parentTournament: AuditEvent['parentTournament'] = null;
    if (
      event.topEntityType !== AuditEntityType.Tournament &&
      event.parentEntityId !== null
    ) {
      parentTournament = {
        id: event.parentEntityId,
        name: tournamentNameMap.get(event.parentEntityId) ?? null,
      };
    }

    let childLevel: AuditEvent['childLevel'] = null;
    if (event.childEntityType !== null && event.childAffectedCount > 0) {
      const countParent = cascadeCountParents.get(event.eventKey);
      const totalCount = countParent
        ? childTotal(
            countParent.entityType,
            countParent.entityId,
            event.childEntityType
          )
        : null;
      childLevel = {
        entityType: event.childEntityType,
        affectedCount: event.childAffectedCount,
        totalCount,
        actionBreakdown: event.childActionBreakdown,
      };
    }

    const referencedUsers = buildReferencedUsers(
      event.sampleChanges,
      refUserMap
    );

    return {
      eventKey: event.eventKey,
      eventId: event.eventId,
      action: event.action,
      actionBreakdown: event.actionBreakdown,
      actionUserId: event.actionUserId,
      actionUser: actionUser
        ? {
            id: actionUser.id,
            playerId: actionUser.playerId,
            osuId: actionUser.osuId,
            username: actionUser.username,
          }
        : null,
      created: event.created,
      isSystem: event.isSystem,
      topEntity: {
        entityType: event.topEntityType,
        entityId: event.topEntityId,
        entityName: topEntityName,
        count: event.topEntityCount,
        entryCount: event.topEntryCount,
      },
      childLevel,
      isCascade: event.isCascade,
      parentTournament,
      changedFields: event.changedFields,
      sampleChanges: event.sampleChanges,
      referencedUsers,
    };
  });

  return { events, nextCursor, hasMore };
}
