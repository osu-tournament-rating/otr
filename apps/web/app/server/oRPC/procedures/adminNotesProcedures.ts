import { AuditEntityType } from '@otr/core/osu';

import { AdminNoteSchema } from '@/lib/orpc/schema/common';
import {
  TournamentAdminMutationResponseSchema,
  TournamentAdminNoteCreateInputSchema,
  TournamentAdminNoteDeleteInputSchema,
  TournamentAdminNoteUpdateInputSchema,
} from '@/lib/orpc/schema/tournament';
import {
  BeatmapAdminNoteCreateInputSchema,
  BeatmapAdminNoteDeleteInputSchema,
  BeatmapAdminNoteUpdateInputSchema,
} from '@/lib/orpc/schema/beatmap';
import {
  GameAdminNoteCreateInputSchema,
  GameAdminNoteDeleteInputSchema,
  GameAdminNoteUpdateInputSchema,
  GameScoreAdminNoteCreateInputSchema,
  GameScoreAdminNoteDeleteInputSchema,
  GameScoreAdminNoteUpdateInputSchema,
  MatchAdminNoteCreateInputSchema,
  MatchAdminNoteDeleteInputSchema,
  MatchAdminNoteUpdateInputSchema,
} from '@/lib/orpc/schema/match';

import { adminMutationProcedure } from './base';
import {
  createAdminNote,
  updateAdminNote,
  deleteAdminNote,
} from './shared/adminNotes';

export const createTournamentAdminNote = adminMutationProcedure
  .input(TournamentAdminNoteCreateInputSchema)
  .output(AdminNoteSchema)
  .route({
    summary: 'Create tournament admin note',
    tags: ['admin'],
    method: 'POST',
    path: '/tournaments/admin-notes',
  })
  .handler(({ input, context }) =>
    createAdminNote(
      context,
      AuditEntityType.Tournament,
      input.tournamentId,
      input.note
    )
  );

export const updateTournamentAdminNote = adminMutationProcedure
  .input(TournamentAdminNoteUpdateInputSchema)
  .output(AdminNoteSchema)
  .route({
    summary: 'Update tournament admin note',
    tags: ['admin'],
    method: 'PATCH',
    path: '/tournaments/admin-notes/{noteId}',
  })
  .handler(({ input, context }) =>
    updateAdminNote(
      context,
      AuditEntityType.Tournament,
      input.noteId,
      input.note
    )
  );

export const deleteTournamentAdminNote = adminMutationProcedure
  .input(TournamentAdminNoteDeleteInputSchema)
  .output(TournamentAdminMutationResponseSchema)
  .route({
    summary: 'Delete tournament admin note',
    tags: ['admin'],
    method: 'DELETE',
    path: '/tournaments/admin-notes/{noteId}',
  })
  .handler(({ input, context }) =>
    deleteAdminNote(context, AuditEntityType.Tournament, input.noteId)
  );

export const createMatchAdminNote = adminMutationProcedure
  .input(MatchAdminNoteCreateInputSchema)
  .output(AdminNoteSchema)
  .route({
    summary: 'Create match admin note',
    tags: ['admin'],
    method: 'POST',
    path: '/matches/admin-notes',
  })
  .handler(({ input, context }) =>
    createAdminNote(context, AuditEntityType.Match, input.matchId, input.note)
  );

export const updateMatchAdminNote = adminMutationProcedure
  .input(MatchAdminNoteUpdateInputSchema)
  .output(AdminNoteSchema)
  .route({
    summary: 'Update match admin note',
    tags: ['admin'],
    method: 'PATCH',
    path: '/matches/admin-notes/{noteId}',
  })
  .handler(({ input, context }) =>
    updateAdminNote(context, AuditEntityType.Match, input.noteId, input.note)
  );

export const deleteMatchAdminNote = adminMutationProcedure
  .input(MatchAdminNoteDeleteInputSchema)
  .output(TournamentAdminMutationResponseSchema)
  .route({
    summary: 'Delete match admin note',
    tags: ['admin'],
    method: 'DELETE',
    path: '/matches/admin-notes/{noteId}',
  })
  .handler(({ input, context }) =>
    deleteAdminNote(context, AuditEntityType.Match, input.noteId)
  );

export const createGameAdminNote = adminMutationProcedure
  .input(GameAdminNoteCreateInputSchema)
  .output(AdminNoteSchema)
  .route({
    summary: 'Create game admin note',
    tags: ['admin'],
    method: 'POST',
    path: '/games/admin-notes',
  })
  .handler(({ input, context }) =>
    createAdminNote(context, AuditEntityType.Game, input.gameId, input.note)
  );

export const updateGameAdminNote = adminMutationProcedure
  .input(GameAdminNoteUpdateInputSchema)
  .output(AdminNoteSchema)
  .route({
    summary: 'Update game admin note',
    tags: ['admin'],
    method: 'PATCH',
    path: '/games/admin-notes/{noteId}',
  })
  .handler(({ input, context }) =>
    updateAdminNote(context, AuditEntityType.Game, input.noteId, input.note)
  );

export const deleteGameAdminNote = adminMutationProcedure
  .input(GameAdminNoteDeleteInputSchema)
  .output(TournamentAdminMutationResponseSchema)
  .route({
    summary: 'Delete game admin note',
    tags: ['admin'],
    method: 'DELETE',
    path: '/games/admin-notes/{noteId}',
  })
  .handler(({ input, context }) =>
    deleteAdminNote(context, AuditEntityType.Game, input.noteId)
  );

export const createScoreAdminNote = adminMutationProcedure
  .input(GameScoreAdminNoteCreateInputSchema)
  .output(AdminNoteSchema)
  .route({
    summary: 'Create score admin note',
    tags: ['admin'],
    method: 'POST',
    path: '/scores/admin-notes',
  })
  .handler(({ input, context }) =>
    createAdminNote(context, AuditEntityType.Score, input.scoreId, input.note)
  );

export const updateScoreAdminNote = adminMutationProcedure
  .input(GameScoreAdminNoteUpdateInputSchema)
  .output(AdminNoteSchema)
  .route({
    summary: 'Update score admin note',
    tags: ['admin'],
    method: 'PATCH',
    path: '/scores/admin-notes/{noteId}',
  })
  .handler(({ input, context }) =>
    updateAdminNote(context, AuditEntityType.Score, input.noteId, input.note)
  );

export const deleteScoreAdminNote = adminMutationProcedure
  .input(GameScoreAdminNoteDeleteInputSchema)
  .output(TournamentAdminMutationResponseSchema)
  .route({
    summary: 'Delete score admin note',
    tags: ['admin'],
    method: 'DELETE',
    path: '/scores/admin-notes/{noteId}',
  })
  .handler(({ input, context }) =>
    deleteAdminNote(context, AuditEntityType.Score, input.noteId)
  );

export const createBeatmapAdminNote = adminMutationProcedure
  .input(BeatmapAdminNoteCreateInputSchema)
  .output(AdminNoteSchema)
  .route({
    summary: 'Create beatmap admin note',
    tags: ['admin'],
    method: 'POST',
    path: '/beatmaps/admin-notes',
  })
  .handler(({ input, context }) =>
    createAdminNote(
      context,
      AuditEntityType.Beatmap,
      input.beatmapId,
      input.note
    )
  );

export const updateBeatmapAdminNote = adminMutationProcedure
  .input(BeatmapAdminNoteUpdateInputSchema)
  .output(AdminNoteSchema)
  .route({
    summary: 'Update beatmap admin note',
    tags: ['admin'],
    method: 'PATCH',
    path: '/beatmaps/admin-notes/{noteId}',
  })
  .handler(({ input, context }) =>
    updateAdminNote(context, AuditEntityType.Beatmap, input.noteId, input.note)
  );

export const deleteBeatmapAdminNote = adminMutationProcedure
  .input(BeatmapAdminNoteDeleteInputSchema)
  .output(TournamentAdminMutationResponseSchema)
  .route({
    summary: 'Delete beatmap admin note',
    tags: ['admin'],
    method: 'DELETE',
    path: '/beatmaps/admin-notes/{noteId}',
  })
  .handler(({ input, context }) =>
    deleteAdminNote(context, AuditEntityType.Beatmap, input.noteId)
  );
