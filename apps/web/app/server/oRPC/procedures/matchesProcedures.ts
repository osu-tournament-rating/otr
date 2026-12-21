import { ORPCError } from '@orpc/server';
import { asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';

import * as schema from '@otr/core/db/schema';
import {
  MatchDetailSchema,
  MatchIdInputSchema,
  MatchMergeLookupSchema,
} from '@/lib/orpc/schema/match';
import { PlayerSchema } from '@/lib/orpc/schema/player';
import type { DatabaseClient } from '@/lib/db';

import { publicProcedure } from './base';
import { KeyTypeSchema, resolveMatchId } from './shared/keyType';
import {
  matchPendingRatingSql,
  reviewerUsernameSql,
} from './shared/verificationDetails';
import { fetchAdminNotes } from './shared/adminNotes';
import { playerColumns } from './shared/beatmapDetails';
import { getMatchGames, getMatchGameRows } from './matches/games';
import { getMatchResults, getRatingAdjustments } from './matches/results';

export const getMatch = publicProcedure
  .input(
    z.object({
      id: z.number().int().positive(),
      keyType: KeyTypeSchema,
    })
  )
  .output(MatchDetailSchema)
  .route({
    summary: 'Get match details',
    description:
      'Fetch match details by ID.\n\n' +
      '**Examples:**\n' +
      '- By o!TR ID: `GET /matches/123`\n' +
      '- By osu! ID: `GET /matches/114455667?keyType=osu`',
    tags: ['public'],
    method: 'GET',
    path: '/matches/{id}',
  })
  .handler(async ({ input, context }) => {
    const { db } = context;
    const matchId = await resolveMatchId(db, input.id, input.keyType);

    const [matchRow] = await db
      .select({
        id: schema.matches.id,
        osuId: schema.matches.osuId,
        tournamentId: schema.matches.tournamentId,
        name: schema.matches.name,
        startTime: schema.matches.startTime,
        endTime: schema.matches.endTime,
        verificationStatus: schema.matches.verificationStatus,
        rejectionReason: schema.matches.rejectionReason,
        warningFlags: schema.matches.warningFlags,
        isLazer: schema.matches.isLazer,
        submittedByUserId: schema.matches.submittedByUserId,
        verifiedByUserId: schema.matches.verifiedByUserId,
        dataFetchStatus: schema.matches.dataFetchStatus,
        pendingRating: matchPendingRatingSql(schema.matches),
        verifiedByUsername: reviewerUsernameSql(
          schema.matches.verifiedByUserId
        ),
        tournamentName: schema.tournaments.name,
        tournamentAbbreviation: schema.tournaments.abbreviation,
        tournamentRuleset: schema.tournaments.ruleset,
        tournamentLobbySize: schema.tournaments.lobbySize,
      })
      .from(schema.matches)
      .leftJoin(
        schema.tournaments,
        eq(schema.tournaments.id, schema.matches.tournamentId)
      )
      .where(eq(schema.matches.id, matchId))
      .limit(1);

    if (!matchRow) {
      throw new ORPCError('NOT_FOUND', {
        message: `Match ${input.id} not found`,
      });
    }

    const gameRows = await getMatchGameRows(db, matchId);
    const mergedMatchesPromise = db
      .select({
        mergedMatchId: schema.matchMerges.mergedMatchId,
        osuId: schema.matchMerges.osuId,
        isLazer: schema.matchMerges.isLazer,
        name: schema.matchMerges.name,
        created: schema.matchMerges.created,
      })
      .from(schema.matchMerges)
      .where(eq(schema.matchMerges.matchId, matchId))
      .orderBy(asc(schema.matchMerges.mergedMatchId));

    const [
      { games, playerIds },
      results,
      ratingAdjustments,
      adminNotes,
      mergedMatches,
    ] = await Promise.all([
      getMatchGames(db, gameRows),
      getMatchResults(db, matchId, matchRow.verificationStatus),
      getRatingAdjustments(db, matchId),
      fetchAdminNotes(db, schema.matchAdminNotes, matchId),
      mergedMatchesPromise,
    ]);
    for (const stat of results.playerMatchStats) playerIds.add(stat.playerId);
    const players = await getMatchPlayers(db, [...playerIds]);
    const {
      tournamentName,
      tournamentAbbreviation,
      tournamentRuleset,
      tournamentLobbySize,
      ...match
    } = matchRow;
    const tournament =
      matchRow.tournamentId != null
        ? {
            id: matchRow.tournamentId,
            name: tournamentName ?? 'Unknown tournament',
            abbreviation: tournamentAbbreviation ?? null,
            ruleset: tournamentRuleset,
            lobbySize: tournamentLobbySize,
          }
        : null;

    return MatchDetailSchema.parse({
      ...match,
      games,
      players,
      ...results,
      ratingAdjustments,
      adminNotes,
      tournament,
      mergedMatches,
    });
  });

async function getMatchPlayers(db: DatabaseClient, playerIds: number[]) {
  if (!playerIds.length) return [];
  const players = await db
    .select({ ...playerColumns, userId: schema.users.id })
    .from(schema.players)
    .leftJoin(schema.users, eq(schema.users.playerId, schema.players.id))
    .where(inArray(schema.players.id, playerIds));
  return players.map((player) => PlayerSchema.parse(player));
}

/**
 * A match that was merged into another, by its old o!TR ID, so its page can
 * point at the match that holds its games.
 */
export const getMatchMerge = publicProcedure
  .input(MatchIdInputSchema)
  .output(MatchMergeLookupSchema)
  .route({
    summary: 'Get the match a merged match went into',
    tags: ['matches'],
    method: 'GET',
    path: '/matches/merges/{id}',
  })
  .handler(async ({ input, context }) => {
    const [row] = await context.db
      .select({
        mergedMatchId: schema.matchMerges.mergedMatchId,
        osuId: schema.matchMerges.osuId,
        isLazer: schema.matchMerges.isLazer,
        name: schema.matchMerges.name,
        created: schema.matchMerges.created,
        matchId: schema.matches.id,
        matchName: schema.matches.name,
      })
      .from(schema.matchMerges)
      .innerJoin(
        schema.matches,
        eq(schema.matches.id, schema.matchMerges.matchId)
      )
      .where(eq(schema.matchMerges.mergedMatchId, input.id))
      .limit(1);

    if (!row) {
      throw new ORPCError('NOT_FOUND', {
        message: `Match ${input.id} was not merged`,
      });
    }

    const { matchId, matchName, ...merge } = row;
    return { ...merge, match: { id: matchId, name: matchName } };
  });
