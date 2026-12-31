import { SQL, and, eq, gte, ilike, inArray, lte, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import * as schema from '@otr/core/db/schema';
import {
  TournamentListItemSchema,
  type TournamentListPageRequest,
  type TournamentListRequest,
} from '@/lib/orpc/schema/tournament';
import type { DatabaseClient } from '@/lib/db';
import { Ruleset, VerificationStatus } from '@otr/core/osu';

import { fetchAdminNotesByReference } from '../shared/adminNotes';
import { containsPattern } from '../shared/likePattern';
import {
  buildTournamentRulesetCondition,
  collectRulesets,
} from '../shared/rulesetFilter';
import { buildTournamentListOrder } from '../shared/tournamentListOrder';
import { tournamentPendingRatingSql } from '../shared/verificationDetails';

const DEFAULT_PAGE_SIZE = 30;
const MAX_PAGE_SIZE = 100;

export function resolveTournamentListPaging(input: TournamentListRequest) {
  const page = Math.max(input.page ?? 1, 1);
  const pageSize = Math.max(
    1,
    Math.min(input.pageSize ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE)
  );

  return { page, pageSize, offset: (page - 1) * pageSize };
}

/** The filters and order the plain and the paged tournament lists share. */
export function buildTournamentListQuery(input: TournamentListPageRequest) {
  const filters: SQL<unknown>[] = [];
  let searchTerm: string | undefined;

  if (input.verified) {
    filters.push(
      eq(schema.tournaments.verificationStatus, VerificationStatus.Verified)
    );
  }

  const rulesetCondition = buildTournamentRulesetCondition(
    collectRulesets(input.ruleset, input.rulesets)
  );

  if (rulesetCondition) {
    filters.push(rulesetCondition);
  }

  if (input.verificationStatus && input.verificationStatus.length > 0) {
    filters.push(
      inArray(schema.tournaments.verificationStatus, input.verificationStatus)
    );
  }

  if (input.rejectionReason !== undefined) {
    filters.push(
      sql`${schema.tournaments.rejectionReason} & ${input.rejectionReason} > 0`
    );
  }

  if (input.submittedBy !== undefined) {
    filters.push(eq(schema.tournaments.submittedByUserId, input.submittedBy));
  }

  if (input.verifiedBy !== undefined) {
    filters.push(eq(schema.tournaments.verifiedByUserId, input.verifiedBy));
  }

  if (input.isLazer !== undefined) {
    filters.push(eq(schema.tournaments.isLazer, input.isLazer));
  }

  if (input.lobbySize && input.lobbySize.length > 0) {
    filters.push(inArray(schema.tournaments.lobbySize, input.lobbySize));
  }

  if (input.minRankRange !== undefined) {
    filters.push(
      gte(schema.tournaments.rankRangeLowerBound, input.minRankRange)
    );
  }

  if (input.maxRankRange !== undefined) {
    filters.push(
      lte(schema.tournaments.rankRangeLowerBound, input.maxRankRange)
    );
  }

  if (input.dateMin) {
    filters.push(gte(schema.tournaments.startTime, input.dateMin));
  }

  if (input.dateMax) {
    filters.push(lte(schema.tournaments.endTime, input.dateMax));
  }

  if (input.searchQuery) {
    searchTerm = input.searchQuery.trim();
    if (searchTerm.length > 0) {
      const searchPattern = containsPattern(searchTerm);
      const nameOrAbbreviation = or(
        ilike(schema.tournaments.name, searchPattern),
        ilike(schema.tournaments.abbreviation, searchPattern)
      );

      if (nameOrAbbreviation) {
        filters.push(nameOrAbbreviation);
      }
    }
  }

  const whereClause = filters.length > 0 ? and(...filters) : undefined;

  const orderBy = buildTournamentListOrder({
    sort: input.sort,
    descending: input.descending,
    searchTerm: searchTerm || undefined,
  });

  return { whereClause, orderBy };
}

/** One page of list items, each with its admin notes. */
export async function fetchTournamentListItems(
  db: DatabaseClient,
  {
    whereClause,
    orderBy,
    limit,
    offset,
  }: {
    whereClause: SQL<unknown> | undefined;
    orderBy: SQL<unknown>[];
    limit: number;
    offset: number;
  }
) {
  const submitterUser = alias(schema.users, 'submitterUser');
  const submitterPlayer = alias(schema.players, 'submitterPlayer');
  const verifierUser = alias(schema.users, 'verifierUser');
  const verifierPlayer = alias(schema.players, 'verifierPlayer');

  const baseQuery = db
    .select({
      id: schema.tournaments.id,
      created: schema.tournaments.created,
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
      submittedByUsername: submitterPlayer.username,
      verifiedByUsername: verifierPlayer.username,
      pendingRating: tournamentPendingRatingSql(schema.tournaments),
    })
    .from(schema.tournaments)
    .leftJoin(
      submitterUser,
      eq(schema.tournaments.submittedByUserId, submitterUser.id)
    )
    .leftJoin(submitterPlayer, eq(submitterUser.playerId, submitterPlayer.id))
    .leftJoin(
      verifierUser,
      eq(schema.tournaments.verifiedByUserId, verifierUser.id)
    )
    .leftJoin(verifierPlayer, eq(verifierUser.playerId, verifierPlayer.id));

  const conditionedQuery =
    whereClause !== undefined ? baseQuery.where(whereClause) : baseQuery;

  const rows = await conditionedQuery
    .orderBy(...orderBy)
    .limit(limit)
    .offset(offset);

  const adminNotesByTournamentId = await fetchAdminNotesByReference(
    db,
    schema.tournamentAdminNotes,
    rows.map((row) => row.id)
  );

  return rows.map((row) =>
    TournamentListItemSchema.parse({
      id: row.id,
      created: row.created,
      name: row.name,
      abbreviation: row.abbreviation,
      forumUrl: row.forumUrl,
      rankRangeLowerBound: row.rankRangeLowerBound,
      ruleset: row.ruleset as Ruleset,
      lobbySize: row.lobbySize,
      startTime: row.startTime ?? null,
      endTime: row.endTime ?? null,
      verificationStatus: row.verificationStatus as VerificationStatus,
      rejectionReason: row.rejectionReason,
      isLazer: row.isLazer,
      submittedByUsername: row.submittedByUsername ?? null,
      verifiedByUsername: row.verifiedByUsername ?? null,
      pendingRating: row.pendingRating,
      adminNotes: adminNotesByTournamentId.get(row.id) ?? [],
    })
  );
}
