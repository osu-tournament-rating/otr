import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { eq, like, sql } from 'drizzle-orm';

import { syncTournamentDateRange, withAuditUserId } from '@otr/core/db';
import { mergeGameScoresInto } from '@otr/core/db/match-merge';
import * as schema from '@otr/core/db/schema';
import { Ruleset, VerificationStatus } from '@otr/core/osu';
import type { LazerMod } from '@otr/core/osu/lazer-mods';

import { readExclusions } from '../matches/refetchExclusions';
import { readCorrections } from '../shared/corrections';
import { updateGameAdminHandler } from '../games/adminProcedures';
import { updateMatchAdminHandler } from '../matches/matchAdminHandlers';
import { updateScoreAdminHandler } from '../scores/adminProcedures';
import { updateTournamentAdminHandler } from '../tournaments/adminProcedures';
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

const NAME = 'admin-partial-saves-';
const EARLIER_ADMIN_OSU_ID = 991_206_000;
const ADMIN_OSU_ID = 991_206_001;
const OSU_ID_BASE = 991_206_100;
const LAZER_MODS: LazerMod[] = [{ acronym: 'HD' }];

/**
 * Every save names only the fields the admin edited. Whatever else changed
 * since the dialog loaded, such as dates the data worker set or a status
 * another admin chose, must survive it.
 */
describe.skipIf(!testDatabaseUrl)('admin saves of edited fields only', () => {
  const { pool, db } = createTestDb(testDatabaseUrl!);
  let earlierAdminId = 0;
  let adminId = 0;
  let seeded: SeededTournament;

  const removeSeed = () =>
    db
      .delete(schema.tournaments)
      .where(like(schema.tournaments.name, `${NAME}%`));

  beforeEach(async () => {
    await removeSeed();
    earlierAdminId ||= await seedAdminUser(db, EARLIER_ADMIN_OSU_ID);
    adminId ||= await seedAdminUser(db, ADMIN_OSU_ID);
    seeded = await seedTournamentTree(db, {
      name: `${NAME}tournament`,
      osuIdBase: OSU_ID_BASE,
      matches: 2,
      playerId: await playerIdOfUser(db, earlierAdminId),
    });
  });

  afterAll(async () => {
    await removeSeed();
    await removePlayers(db, [EARLIER_ADMIN_OSU_ID, ADMIN_OSU_ID]);
    await pool.end();
  });

  const context = () => ({ db, session: adminSession(adminId) });

  it('preserves a corrected tournament start time when match dates are synchronized', async () => {
    const id = seeded.tournamentId;
    const startTime = '2025-12-15T00:00:00.000Z';
    await updateTournamentAdminHandler({
      input: { id, startTime },
      context: context(),
    });
    await syncTournamentDateRange(db, id);
    const t = await db.query.tournaments.findFirst({
      where: eq(schema.tournaments.id, id),
    });
    expect(new Date(t!.startTime!).toISOString()).toBe(startTime);
  });

  it('can release a recorded deletion before the first historical comparison', async () => {
    const id = seeded.matchIds[0]!;
    await db.insert(schema.legacyRefetches).values({ matchId: id });
    await db.transaction((tx) =>
      withAuditUserId(tx, adminId, () =>
        tx
          .delete(schema.gameScores)
          .where(eq(schema.gameScores.id, seeded.scoreIds[0]!))
      )
    );
    const restorePlays = await readExclusions(db, id);
    expect(restorePlays).toHaveLength(1);
    expect(restorePlays[0]?.auditId).toBeGreaterThan(0);
    await updateMatchAdminHandler({
      input: { id, restorePlays },
      context: context(),
    });
    expect(await readExclusions(db, id)).toEqual([]);
    const legacy = await db.query.legacyRefetches.findFirst({
      where: eq(schema.legacyRefetches.matchId, id),
    });
    expect(legacy?.pending).toBeNull();
  });

  it('restores only the selected deleted play on the next refetch and audits the release', async () => {
    const id = seeded.matchIds[0]!;
    const gameId = seeded.gameIds[0]!;
    const sid = seeded.scoreIds[0]!;
    await db.transaction((tx) =>
      withAuditUserId(tx, adminId, async () => {
        await tx.delete(schema.gameScores).where(eq(schema.gameScores.id, sid));
        await tx.delete(schema.games).where(eq(schema.games.id, gameId));
      })
    );
    const items = await readExclusions(db, id);
    const game = items.filter((i) => i.playerId === null);
    expect(game).toHaveLength(1);
    const restore = () =>
      updateMatchAdminHandler({
        input: { id, restorePlays: game },
        context: context(),
      });
    await restore();
    await expect(restore()).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await readExclusions(db, id)).toEqual(
      items.filter((i) => i.playerId !== null)
    );
    const entries = await pool.query(
      `select action_user_id, changes->'excluded_plays'->'originalValue' as restored from match_audits where reference_id=$1 and changes ? 'excluded_plays'`,
      [id]
    );
    expect(entries.rows).toEqual([{ action_user_id: adminId, restored: game }]);
  });

  it('refuses to restore a discarded score after a merge fills the same player slot', async () => {
    const id = seeded.matchIds[0]!,
      parentId = seeded.gameIds[0]!,
      childId = seeded.gameIds[1]!;
    await db
      .update(schema.games)
      .set({ matchId: id })
      .where(eq(schema.games.id, childId));
    await db.transaction((tx) =>
      withAuditUserId(tx, adminId, () =>
        tx
          .delete(schema.gameScores)
          .where(eq(schema.gameScores.id, seeded.scoreIds[0]!))
      )
    );
    const restorePlays = await readExclusions(db, id);
    expect(restorePlays).toHaveLength(1);
    await db.transaction((tx) =>
      withAuditUserId(tx, adminId, () =>
        mergeGameScoresInto(tx, parentId, [childId])
      )
    );
    await expect(
      updateMatchAdminHandler({
        input: { id, restorePlays },
        context: context(),
      })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await readExclusions(db, id)).toEqual([]);
    expect(
      await db
        .select()
        .from(schema.removedScores)
        .where(eq(schema.removedScores.matchId, id))
    ).toHaveLength(1);
  });

  it('restores a name and rejects its match in a single save', async () => {
    const id = seeded.matchIds[0]!;
    await updateMatchAdminHandler({
      input: { id, name: 'Edited' },
      context: context(),
    });
    await observeName('Original');
    const clearModifications = await readCorrections(db, 'matches', id);
    await updateMatchAdminHandler({
      input: {
        id,
        clearModifications,
        verificationStatus: VerificationStatus.Rejected,
      },
      context: context(),
    });
    expect(
      await db.query.matches.findFirst({ where: eq(schema.matches.id, id) })
    ).toMatchObject({
      name: 'Original',
      verificationStatus: VerificationStatus.Rejected,
    });
  });

  const observeName = async (name: string) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('otr.refetch','on',true)`);
      await tx
        .update(schema.matches)
        .set({ name })
        .where(eq(schema.matches.id, seeded.matchIds[0]!));
    });

  it.each(['Original', 'Fixed'])(
    'can restore the latest value %s, even when osu! matches the correction',
    async (name) => {
      const id = seeded.matchIds[0]!;
      await updateMatchAdminHandler({
        input: { id, name: 'Fixed', endTime: '2026-06-01T00:00:00Z' },
        context: context(),
      });
      await observeName(name);
      await observeName(name);
      const active = await readCorrections(db, 'matches', id);
      const selected = active.filter((item) => item.field === 'name');
      expect(selected).toHaveLength(1);
      await updateMatchAdminHandler({
        input: { id, clearModifications: selected },
        context: context(),
      });
      const match = await db.query.matches.findFirst({
        where: eq(schema.matches.id, id),
        with: { modifications: true },
      });
      expect(match?.name).toBe(name);
      expect(match?.modifications.map((m) => m.field)).toEqual(['end_time']);
      expect(
        (
          await pool.query(
            `SELECT changes->'name'->>'modification' AS op FROM match_audits
      WHERE reference_id=$1 AND action_type=1 AND changes ? 'name' ORDER BY id`,
            [id]
          )
        ).rows
      ).toEqual([{ op: 'set' }, { op: 'preserve' }, { op: 'clear' }]);
      await observeName('Next');
      expect(
        (await db.query.matches.findFirst({ where: eq(schema.matches.id, id) }))
          ?.name
      ).toBe('Next');
    }
  );

  it('refuses stale restore requests after another refetch or admin save', async () => {
    const id = seeded.matchIds[0]!;
    const save = (name: string) =>
      updateMatchAdminHandler({ input: { id, name }, context: context() });
    await save('Corrected');
    await observeName('First');
    const restore = (
      clearModifications: Awaited<ReturnType<typeof readCorrections>>
    ) =>
      updateMatchAdminHandler({
        input: { id, clearModifications },
        context: context(),
      });
    const first = await readCorrections(db, 'matches', id);
    await observeName('Second');
    await expect(restore(first)).rejects.toMatchObject({ code: 'CONFLICT' });
    const second = await readCorrections(db, 'matches', id);
    await save('Replacement');
    await expect(restore(second)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(
      (await db.query.matches.findFirst({ where: eq(schema.matches.id, id) }))
        ?.name
    ).toBe('Replacement');
  });

  it('keeps a tournament’s dates, status and reviewer when only its abbreviation is saved', async () => {
    await db
      .update(schema.tournaments)
      .set({
        verificationStatus: VerificationStatus.Verified,
        verifiedByUserId: earlierAdminId,
        rejectionReason: 0,
      })
      .where(eq(schema.tournaments.id, seeded.tournamentId));
    const selectTournament = () =>
      db.query.tournaments.findFirst({
        columns: {
          abbreviation: true,
          startTime: true,
          endTime: true,
          verificationStatus: true,
          verifiedByUserId: true,
        },
        where: eq(schema.tournaments.id, seeded.tournamentId),
      });
    const before = await selectTournament();

    await updateTournamentAdminHandler({
      input: { id: seeded.tournamentId, abbreviation: 'EDITED' },
      context: context(),
    });

    expect(await selectTournament()).toEqual({
      ...before!,
      abbreviation: 'EDITED',
    });
  });

  it('keeps a match’s dates, status and reviewer when only its name is saved', async () => {
    const [matchId] = seeded.matchIds;
    await db
      .update(schema.matches)
      .set({
        verificationStatus: VerificationStatus.Rejected,
        verifiedByUserId: earlierAdminId,
        rejectionReason: 1,
      })
      .where(eq(schema.matches.id, matchId!));
    const selectMatch = () =>
      db.query.matches.findFirst({
        columns: {
          name: true,
          startTime: true,
          endTime: true,
          verificationStatus: true,
          rejectionReason: true,
          verifiedByUserId: true,
        },
        where: eq(schema.matches.id, matchId!),
      });
    const before = await selectMatch();

    await updateMatchAdminHandler({
      input: { id: matchId!, name: `${NAME}edited match` },
      context: context(),
    });

    expect(await selectMatch()).toEqual({
      ...before!,
      name: `${NAME}edited match`,
    });
  });

  it('keeps a game’s status and lazer mods when only its ruleset is saved', async () => {
    const [gameId] = seeded.gameIds;
    await db
      .update(schema.games)
      .set({
        verificationStatus: VerificationStatus.PreRejected,
        rejectionReason: 2,
        lazerMods: LAZER_MODS,
      })
      .where(eq(schema.games.id, gameId!));
    const selectGame = () =>
      db.query.games.findFirst({
        columns: {
          ruleset: true,
          startTime: true,
          verificationStatus: true,
          rejectionReason: true,
          lazerMods: true,
        },
        where: eq(schema.games.id, gameId!),
      });
    const before = await selectGame();

    await updateGameAdminHandler({
      input: { id: gameId!, ruleset: Ruleset.Taiko },
      context: context(),
    });

    expect(await selectGame()).toEqual({ ...before!, ruleset: Ruleset.Taiko });
  });

  it('keeps a score’s status and lazer mods when only its placement is saved', async () => {
    const [scoreId] = seeded.scoreIds;
    await db
      .update(schema.gameScores)
      .set({
        verificationStatus: VerificationStatus.Verified,
        lazerMods: LAZER_MODS,
      })
      .where(eq(schema.gameScores.id, scoreId!));
    const selectScore = () =>
      db.query.gameScores.findFirst({
        columns: {
          placement: true,
          verificationStatus: true,
          lazerMods: true,
        },
        where: eq(schema.gameScores.id, scoreId!),
      });
    const before = await selectScore();

    await updateScoreAdminHandler({
      input: { id: scoreId!, placement: 2 },
      context: context(),
    });

    expect(await selectScore()).toEqual({ ...before!, placement: 2 });
  });
});
