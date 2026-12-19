import { ORPCError } from '@orpc/server';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { AuditEntityType, Ruleset } from '@otr/core/osu';
import type { DatabaseClient } from '@/lib/db';
import type { AdminNoteSchema } from '@/lib/orpc/schema/common';

import { ensureAdminSession } from './adminGuard';
import { defaultRulesetSql } from './defaultRuleset';

export const adminNoteTargets = {
  [AuditEntityType.Tournament]: {
    parent: schema.tournaments,
    notes: schema.tournamentAdminNotes,
  },
  [AuditEntityType.Match]: {
    parent: schema.matches,
    notes: schema.matchAdminNotes,
  },
  [AuditEntityType.Game]: {
    parent: schema.games,
    notes: schema.gameAdminNotes,
  },
  [AuditEntityType.Score]: {
    parent: schema.gameScores,
    notes: schema.gameScoreAdminNotes,
  },
  [AuditEntityType.Beatmap]: {
    parent: schema.beatmaps,
    notes: schema.beatmapAdminNotes,
  },
};

type NoteTable = (typeof adminNoteTargets)[AuditEntityType]['notes'];
type AdminNote = ReturnType<typeof AdminNoteSchema.parse>;
type AdminContext = {
  db: DatabaseClient;
  session: Parameters<typeof ensureAdminSession>[0];
};

function selectNotes(db: DatabaseClient, table: NoteTable) {
  return db
    .select({
      id: table.id,
      referenceId: table.referenceId,
      note: table.note,
      created: table.created,
      updated: table.updated,
      userId: schema.users.id,
      userLastLogin: schema.users.lastLogin,
      playerId: schema.players.id,
      playerOsuId: schema.players.osuId,
      playerUsername: schema.players.username,
      playerCountry: schema.players.country,
      playerDefaultRuleset: defaultRulesetSql(schema.players.id),
    })
    .from(table)
    .leftJoin(schema.users, eq(schema.users.id, table.adminUserId))
    .leftJoin(schema.players, eq(schema.players.id, schema.users.playerId));
}

type NoteRow = Awaited<ReturnType<typeof selectNotes>>[number];

function mapNote(row: NoteRow): AdminNote {
  return {
    id: row.id,
    referenceId: row.referenceId,
    note: row.note,
    created: row.created,
    updated: row.updated,
    adminUser:
      row.userId != null && row.playerId != null
        ? {
            id: row.userId,
            lastLogin: row.userLastLogin,
            player: {
              id: row.playerId,
              osuId: row.playerOsuId ?? -1,
              username: row.playerUsername ?? 'Unknown',
              country: row.playerCountry ?? '',
              defaultRuleset: row.playerDefaultRuleset,
              userId: row.userId,
            },
          }
        : {
            id: -1,
            lastLogin: null,
            player: {
              id: -1,
              osuId: -1,
              username: 'Unknown',
              country: '',
              defaultRuleset: Ruleset.Osu,
              userId: null,
            },
          },
  };
}

export async function fetchAdminNotesByReference(
  db: DatabaseClient,
  table: NoteTable,
  referenceIds: number[]
) {
  const grouped = new Map<number, AdminNote[]>();
  if (!referenceIds.length) return grouped;

  const rows = await selectNotes(db, table)
    .where(inArray(table.referenceId, referenceIds))
    .orderBy(desc(table.created), desc(table.id));
  for (const row of rows) {
    const notes = grouped.get(row.referenceId) ?? [];
    notes.push(mapNote(row));
    grouped.set(row.referenceId, notes);
  }
  return grouped;
}

export async function fetchAdminNotes(
  db: DatabaseClient,
  table: NoteTable,
  referenceId: number
) {
  const grouped = await fetchAdminNotesByReference(db, table, [referenceId]);
  return grouped.get(referenceId) ?? [];
}

async function loadSavedNote(
  db: DatabaseClient,
  table: NoteTable,
  id: number,
  action: 'created' | 'updated'
) {
  const [row] = await selectNotes(db, table).where(eq(table.id, id));
  if (!row) {
    throw new ORPCError('INTERNAL_SERVER_ERROR', {
      message: `Unable to load ${action} admin note`,
    });
  }
  return mapNote(row);
}

export async function createAdminNote(
  { db, session }: AdminContext,
  target: AuditEntityType,
  referenceId: number,
  note: string
) {
  const { adminUserId } = ensureAdminSession(session);
  const { parent, notes } = adminNoteTargets[target];

  // Notes can outlive their parent. Only new notes require a live record.
  const [record] = await db
    .select({ id: parent.id })
    .from(parent)
    .where(eq(parent.id, referenceId));
  if (!record) {
    throw new ORPCError('NOT_FOUND', {
      message: `${AuditEntityType[target]} not found`,
    });
  }

  const [created] = await db
    .insert(notes)
    .values({ referenceId, adminUserId, note })
    .returning({ id: notes.id });
  return loadSavedNote(db, notes, created.id, 'created');
}

function ownedNote(table: NoteTable, noteId: number, adminUserId: number) {
  return and(eq(table.id, noteId), eq(table.adminUserId, adminUserId));
}

// Check ownership in the write itself. Only a failed write needs a second
// lookup to distinguish a missing note from another admin's note.
async function rejectNoteWrite(
  db: DatabaseClient,
  table: NoteTable,
  noteId: number
): Promise<never> {
  const [existing] = await db
    .select({ id: table.id })
    .from(table)
    .where(eq(table.id, noteId));
  if (!existing) {
    throw new ORPCError('NOT_FOUND', { message: 'Admin note not found' });
  }
  throw new ORPCError('FORBIDDEN', {
    message: 'You can only modify your own admin notes',
  });
}

export async function updateAdminNote(
  { db, session }: AdminContext,
  target: AuditEntityType,
  noteId: number,
  note: string
) {
  const { adminUserId } = ensureAdminSession(session);
  const { notes } = adminNoteTargets[target];
  const [updated] = await db
    .update(notes)
    .set({ note, updated: sql`CURRENT_TIMESTAMP` })
    .where(ownedNote(notes, noteId, adminUserId))
    .returning({ id: notes.id });
  if (!updated) return rejectNoteWrite(db, notes, noteId);

  return loadSavedNote(db, notes, noteId, 'updated');
}

export async function deleteAdminNote(
  { db, session }: AdminContext,
  target: AuditEntityType,
  noteId: number
) {
  const { adminUserId } = ensureAdminSession(session);
  const { notes } = adminNoteTargets[target];
  const [deleted] = await db
    .delete(notes)
    .where(ownedNote(notes, noteId, adminUserId))
    .returning({ id: notes.id });
  if (!deleted) return rejectNoteWrite(db, notes, noteId);

  return { success: true } as const;
}
