import { asc, desc, eq, inArray } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import type { DatabaseClient } from '@/lib/db';
import { Mods, Team } from '@otr/core/osu';

import { fetchAdminNotesByReference } from '../shared/adminNotes';
import {
  gameReviewerUsernameSql,
  matchPendingRatingSql,
  reviewerUsernameSql,
} from '../shared/verificationDetails';
import { deriveTournamentWinRecord } from '../shared/winRecord';
import { beatmapColumns } from '../shared/beatmapDetails';

async function getTournamentGames(db: DatabaseClient, matchIds: number[]) {
  const gameRows = matchIds.length
    ? await db
        .select({
          id: schema.games.id,
          osuId: schema.games.osuId,
          matchId: schema.games.matchId,
          beatmapId: schema.games.beatmapId,
          ruleset: schema.games.ruleset,
          scoringType: schema.games.scoringType,
          teamType: schema.games.teamType,
          startTime: schema.games.startTime,
          endTime: schema.games.endTime,
          verificationStatus: schema.games.verificationStatus,
          rejectionReason: schema.games.rejectionReason,
          warningFlags: schema.games.warningFlags,
          verifiedByUsername: gameReviewerUsernameSql(schema.games),
          mods: schema.games.mods,
          lazerMods: schema.games.lazerMods,
          beatmap: beatmapColumns,
        })
        .from(schema.games)
        .leftJoin(
          schema.beatmaps,
          eq(schema.beatmaps.id, schema.games.beatmapId)
        )
        .where(inArray(schema.games.matchId, matchIds))
        .orderBy(asc(schema.games.startTime), asc(schema.games.id))
    : [];
  const gameIds = gameRows.map((g) => g.id);
  const gameAdminNotesByGameId = await fetchAdminNotesByReference(
    db,
    schema.gameAdminNotes,
    gameIds
  );

  const games = gameRows.map((game) => ({
    ...game,
    // Tournament rows only have the forced mods, without individual scores.
    isFreeMod: (game.mods & Mods.FreeModAllowed) === Mods.FreeModAllowed,
    adminNotes: gameAdminNotesByGameId.get(game.id) ?? [],
  }));
  return Map.groupBy(games, (game) => game.matchId);
}

async function getTournamentRosters(db: DatabaseClient, matchIds: number[]) {
  const rosterRows = matchIds.length
    ? await db
        .select({
          matchId: schema.matchRosters.matchId,
          roster: schema.matchRosters.roster,
          team: schema.matchRosters.team,
          score: schema.matchRosters.score,
        })
        .from(schema.matchRosters)
        .where(inArray(schema.matchRosters.matchId, matchIds))
    : [];

  return Map.groupBy(
    rosterRows.map((row) => ({
      ...row,
      roster: row.roster ?? [],
      team: row.team as Team,
    })),
    (row) => row.matchId
  );
}

export async function getTournamentMatches(
  db: DatabaseClient,
  tournamentId: number
) {
  const matchRows = await db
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
      verifiedByUsername: reviewerUsernameSql(schema.matches.verifiedByUserId),
      pendingRating: matchPendingRatingSql(schema.matches),
      dataFetchStatus: schema.matches.dataFetchStatus,
    })
    .from(schema.matches)
    .where(eq(schema.matches.tournamentId, tournamentId))
    .orderBy(desc(schema.matches.startTime), desc(schema.matches.id));

  const matchIds = matchRows.map((match) => match.id);

  const games = await getTournamentGames(db, matchIds);
  const notes = await fetchAdminNotesByReference(
    db,
    schema.matchAdminNotes,
    matchIds
  );
  const rosters = await getTournamentRosters(db, matchIds);

  return matchRows.map((match) => ({
    ...match,
    games: games.get(match.id) ?? [],
    adminNotes: notes.get(match.id) ?? [],
    winRecord: deriveTournamentWinRecord(
      match.id,
      match.verificationStatus,
      rosters.get(match.id) ?? []
    ),
  }));
}
