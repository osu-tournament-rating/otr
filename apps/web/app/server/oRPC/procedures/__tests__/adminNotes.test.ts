import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { call } from '@orpc/server';
import { eq, like } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { Ruleset } from '@otr/core/osu';

import { router } from '../../router';
import { createPlaceholderBeatmap } from '../tournaments/beatmapPlaceholders';
import { getMatch } from '../matchesProcedures';
import { getTournament } from '../tournamentsProcedures';
import {
  adminSession,
  createTestDb,
  playerIdOfUser,
  removePlayers,
  seedAdminUser,
  seedTournamentTree,
  testDatabaseUrl,
  type SeededTournament,
} from './test-utils';

const NAME = 'admin-note-details-';
const AUTHOR = 991_226_000;
const OTHER = 991_226_001;
const BEATMAP = 991_226_002;

describe.skipIf(!testDatabaseUrl)('admin notes', () => {
  const { db, pool } = createTestDb(testDatabaseUrl!);
  let authorId: number;
  let otherId: number;
  let beatmapId: number;
  let seeded: SeededTournament;

  async function cleanUp() {
    for (const table of [
      schema.tournamentAdminNotes,
      schema.matchAdminNotes,
      schema.gameAdminNotes,
      schema.gameScoreAdminNotes,
    ]) {
      await db.delete(table).where(like(table.note, NAME + '%'));
    }
    await db
      .delete(schema.tournaments)
      .where(eq(schema.tournaments.name, NAME));
    await db.delete(schema.beatmaps).where(eq(schema.beatmaps.osuId, BEATMAP));
    await removePlayers(db, [AUTHOR, OTHER]);
  }

  beforeAll(async () => {
    await cleanUp();
    authorId = await seedAdminUser(db, AUTHOR);
    otherId = await seedAdminUser(db, OTHER);
    const [beatmap] = await db
      .insert(schema.beatmaps)
      .values(createPlaceholderBeatmap(BEATMAP, Ruleset.Osu))
      .returning({ id: schema.beatmaps.id });
    beatmapId = beatmap.id;
    seeded = await seedTournamentTree(db, {
      name: NAME,
      osuIdBase: 991_226_100,
      matches: 4,
      playerId: await playerIdOfUser(db, authorId),
    });
  });

  afterAll(async () => {
    await cleanUp();
    await pool.end();
  });

  it('shows newest notes first and keeps notes with their own match, game and score', async () => {
    const [matchId, siblingId] = seeded.matchIds;
    const [gameId, otherGameId] = seeded.gameIds;
    const [scoreId] = seeded.scoreIds;
    const notes = (referenceId: number, label: string) => [
      {
        referenceId,
        note: NAME + label + ' old',
        adminUserId: null,
        created: '2026-01-01T00:00:00Z',
      },
      {
        referenceId,
        note: NAME + label + ' new',
        adminUserId: authorId,
        created: '2026-01-02T00:00:00Z',
      },
      {
        referenceId,
        note: NAME + label + ' middle',
        adminUserId: authorId,
        created: '2026-01-01T12:00:00Z',
      },
    ];
    await db
      .insert(schema.matchAdminNotes)
      .values([...notes(matchId, 'match'), ...notes(siblingId, 'sibling')]);
    await db
      .insert(schema.gameAdminNotes)
      .values([...notes(gameId, 'game'), ...notes(otherGameId, 'other game')]);
    await db.insert(schema.gameScoreAdminNotes).values(notes(scoreId, 'score'));

    const context = { db, headers: new Headers() };
    const match = await call(
      getMatch,
      { id: matchId, keyType: 'otr' },
      { context }
    );
    const expected = (label: string) =>
      [' new', ' middle', ' old'].map((suffix) => NAME + label + suffix);
    const text = (item: { note: string }) => item.note;
    expect(match.adminNotes.map(text)).toEqual(expected('match'));
    expect(match.games[0].adminNotes.map(text)).toEqual(expected('game'));
    expect(match.games[0].scores[0].adminNotes.map(text)).toEqual(
      expected('score')
    );
    expect(match.adminNotes[0].adminUser).toMatchObject({
      id: authorId,
      player: { osuId: AUTHOR },
    });
    expect(match.adminNotes[2].adminUser.player.username).toBe('Unknown');

    const tournament = await call(
      getTournament,
      { id: seeded.tournamentId },
      { context }
    );
    const sibling = tournament.matches.find((item) => item.id === siblingId);
    expect(sibling?.adminNotes.map(text)).toEqual(expected('sibling'));
    expect(sibling?.games[0].adminNotes.map(text)).toEqual(
      expected('other game')
    );
  });

  it.each([
    [
      'tournaments',
      schema.tournamentAdminNotes,
      'tournamentId',
      () => seeded.tournamentId,
    ],
    ['matches', schema.matchAdminNotes, 'matchId', () => seeded.matchIds[2]],
    ['games', schema.gameAdminNotes, 'gameId', () => seeded.gameIds[2]],
    ['scores', schema.gameScoreAdminNotes, 'scoreId', () => seeded.scoreIds[2]],
    ['beatmaps', schema.beatmapAdminNotes, 'beatmapId', () => beatmapId],
  ] as const)(
    '%s allow only the author to edit or delete a note',
    async (route, table, key, getId) => {
      const { create, update, delete: remove } = router[route].adminNotes;
      const referenceId = getId();
      const context = { db, session: adminSession(authorId) };
      const other = { db, session: adminSession(otherId) };
      const created = await create['~orpc'].handler({
        context,
        input: { [key]: referenceId, note: NAME + 'original' },
      } as never);
      expect(created).toMatchObject({
        referenceId,
        adminUser: { id: authorId },
      });
      const noteId = created.id;
      const input = { noteId, note: NAME + 'edited' };
      const [stored] = await db
        .select({ referenceId: table.referenceId, note: table.note })
        .from(table)
        .where(eq(table.id, noteId));
      expect(stored).toEqual({ referenceId, note: NAME + 'original' });
      await expect(
        update['~orpc'].handler({ context: other, input } as never)
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        remove['~orpc'].handler({ context: other, input: { noteId } } as never)
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(
        await update['~orpc'].handler({ context, input } as never)
      ).toMatchObject({
        id: noteId,
        note: input.note,
        updated: expect.any(String),
      });
      await remove['~orpc'].handler({ context, input: { noteId } } as never);
      await expect(
        update['~orpc'].handler({ context, input } as never)
      ).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    }
  );

  it('refuses new notes on a deleted match', async () => {
    const matchId = seeded.matchIds[3];
    await db.delete(schema.matches).where(eq(schema.matches.id, matchId));
    await expect(
      router.matches.adminNotes.create['~orpc'].handler({
        context: { db, session: adminSession(authorId) },
        input: { matchId, note: NAME + 'late' },
      } as never)
    ).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Match not found' });
  });
});
