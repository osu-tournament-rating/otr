import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { withAdminEdit, withAuditUserId } from '@otr/core/db';
import * as schema from '@otr/core/db/schema';
import {
  ScoreRejectionReason,
  Team,
  TeamType,
  VerificationStatus,
} from '@otr/core/osu';
import { updateGameAdminHandler } from '../games/adminProcedures';
import { updateMatchAdminHandler } from '../matches/matchAdminHandlers';
import { updateScoreAdminHandler } from '../scores/adminProcedures';
import { updateTournamentAdminHandler } from '../tournaments/adminProcedures';
import {
  adminSession,
  createTestDb,
  playerIdOfUser,
  removePlayers,
  rolledBackTransactions,
  seedAdminUser,
  seedTournamentTree,
  testDatabaseUrl,
  type SeededTournament,
} from './test-utils';

const player = 991_265_000;
const name = 'audit-field-ownership';
describe.skipIf(!testDatabaseUrl)('object modifications', () => {
  const { db, pool } = createTestDb(testDatabaseUrl!);
  let admin: number;
  let tree: SeededTournament;
  const context = () => ({ db, session: adminSession(admin) });
  const cleanup = () =>
    db.delete(schema.tournaments).where(eq(schema.tournaments.name, name));
  beforeEach(async () => {
    await cleanup();
    admin ??= await seedAdminUser(db, player);
    tree = await seedTournamentTree(db, {
      name,
      osuIdBase: player + 1,
      matches: 2,
      playerId: await playerIdOfUser(db, admin),
    });
  });
  afterAll(async () => {
    await cleanup();
    await removePlayers(db, [player]);
    await pool.end();
  });

  it('links each changed field to the exact audit and advances only the edited field', async () => {
    const id = tree.gameIds[0]!;
    const edit = (mods: number) =>
      updateGameAdminHandler({
        input: { id, mods, scoringType: 1 },
        context: context(),
      });
    await edit(8);
    await edit(8);
    await edit(16);
    const audits = await db
      .select()
      .from(schema.gameAudits)
      .where(eq(schema.gameAudits.referenceId, id))
      .orderBy(schema.gameAudits.id);
    expect(audits).toHaveLength(3);
    expect(audits[1]!.changes).toMatchObject({
      mods: { originalValue: 0, newValue: 8, modification: 'set' },
      scoring_type: { originalValue: 3, newValue: 1, modification: 'set' },
    });
    const game = await db.query.games.findFirst({
      where: eq(schema.games.id, id),
      with: { modifications: { with: { audit: true } } },
    });
    expect(
      game!.modifications
        .map((m) => [
          m.field,
          m.audit.id,
          m.audit.actionUserId,
          m.audit.eventId,
        ])
        .sort()
    ).toEqual([
      ['mods', audits[2]!.id, admin, audits[2]!.eventId],
      ['scoring_type', audits[1]!.id, admin, audits[1]!.eventId],
    ]);
  });

  it('separates direct edits from verification cascades and admin-attributed automation', async () => {
    const id = tree.matchIds[0]!;
    const gid = tree.gameIds[0]!;
    const sid = tree.scoreIds[0]!;
    await updateTournamentAdminHandler({
      input: { id: tree.tournamentId, abbreviation: 'FIX' },
      context: context(),
    });
    await updateMatchAdminHandler({
      input: {
        id,
        name: 'Corrected',
        verificationStatus: VerificationStatus.Rejected,
      },
      context: context(),
    });
    await db.transaction((tx) =>
      withAuditUserId(tx, admin, async () => {
        await tx
          .update(schema.games)
          .set({ teamType: TeamType.TeamVs })
          .where(eq(schema.games.id, gid));
        await tx
          .update(schema.gameScores)
          .set({ team: Team.Red })
          .where(eq(schema.gameScores.id, sid));
      })
    );
    const t = await db.query.tournaments.findFirst({
      where: eq(schema.tournaments.id, tree.tournamentId),
      with: { modifications: true },
    });
    const match = await db.query.matches.findFirst({
      where: eq(schema.matches.id, id),
      with: {
        modifications: true,
        games: {
          with: {
            modifications: true,
            gameScores: { with: { modifications: true } },
          },
        },
      },
    });
    expect(t!.modifications.map((m) => m.field)).toEqual(['abbreviation']);
    expect(match!.modifications.map((m) => m.field)).toEqual(['name']);
    expect(match!.games[0]!.modifications).toEqual([]);
    expect(match!.games[0]!.gameScores[0]!.modifications).toEqual([]);
  });

  it('keeps an explicit null edit, releases a cleared override and retains the history on delete', async () => {
    const id = tree.scoreIds[0]!;
    await db
      .update(schema.gameScores)
      .set({ statMiss: 3 })
      .where(eq(schema.gameScores.id, id));
    await updateScoreAdminHandler({
      input: { id, scoreOverride: 250000, statMiss: null },
      context: context(),
    });
    const read = () =>
      db.query.gameScoreModifications.findMany({
        where: eq(schema.gameScoreModifications.objectId, id),
        with: { audit: true },
      });
    expect((await read()).map((m) => m.field).sort()).toEqual([
      'score_override',
      'stat_miss',
    ]);
    await updateScoreAdminHandler({
      input: { id, scoreOverride: null },
      context: context(),
    });
    const current = await read();
    expect(current.map((m) => m.field)).toEqual(['stat_miss']);
    expect(current[0]!.audit.changes).toMatchObject({
      stat_miss: { originalValue: 3, newValue: null },
    });
    await db.delete(schema.gameScores).where(eq(schema.gameScores.id, id));
    expect(await read()).toEqual([]);
    const audit = await db.query.gameScoreAudits.findFirst({
      where: eq(schema.gameScoreAudits.id, current[0]!.auditId),
    });
    expect(audit).toMatchObject({
      referenceId: null,
      referenceIdLock: id,
      actionUserId: admin,
    });
  });

  it('keeps the last direct edit within one event even after a system update', async () => {
    const id = tree.matchIds[0]!;
    await db.transaction((tx) =>
      withAdminEdit(tx, admin, 'matches', id, async () => {
        for (const value of ['First', 'Second']) {
          await tx
            .update(schema.matches)
            .set({ name: value })
            .where(eq(schema.matches.id, id));
        }
      })
    );
    await db
      .update(schema.matches)
      .set({ name: 'From osu!' })
      .where(eq(schema.matches.id, id));
    const history = await db
      .select()
      .from(schema.matchAudits)
      .where(eq(schema.matchAudits.referenceId, id))
      .orderBy(schema.matchAudits.id);
    expect(history).toHaveLength(4);
    expect(history[1]!.eventId).not.toBeNull();
    expect(history[2]!.eventId).toBe(history[1]!.eventId);
    const links = await db.query.matchModifications.findMany({
      where: eq(schema.matchModifications.objectId, id),
    });
    expect(links).toEqual([
      { objectId: id, field: 'name', auditId: history[2]!.id },
    ]);
    expect(history[2]!.changes).toMatchObject({ name: { newValue: 'Second' } });
  });

  it('does not activate a historical audit imported directly', async () => {
    const id = tree.gameIds[0]!;
    await db.insert(schema.gameAudits).values({
      referenceIdLock: id,
      referenceId: id,
      actionUserId: admin,
      actionType: 1,
      changes: { mods: { originalValue: 8, newValue: 0, modification: 'set' } },
    });
    expect(
      await db.query.gameModifications.findMany({
        where: eq(schema.gameModifications.objectId, id),
      })
    ).toEqual([]);
  });

  it('tracks a direct change to the rejection reason on a rejected score', async () => {
    const id = tree.scoreIds[0]!;
    await db
      .update(schema.gameScores)
      .set({
        verificationStatus: VerificationStatus.Rejected,
        rejectionReason: ScoreRejectionReason.ScoreBelowMinimum,
      })
      .where(eq(schema.gameScores.id, id));
    await updateScoreAdminHandler({
      input: { id, rejectionReason: ScoreRejectionReason.InvalidMods },
      context: context(),
    });
    const links = await db.query.gameScoreModifications.findMany({
      where: eq(schema.gameScoreModifications.objectId, id),
      with: { audit: true },
    });
    expect(links.map((m) => m.field)).toEqual(['rejection_reason']);
    expect(links[0]!.audit.changes).toMatchObject({
      rejection_reason: { originalValue: 1, newValue: 2, modification: 'set' },
    });
  });

  it('rejects removing the field from an owning audit', async () => {
    const id = tree.gameIds[0]!;
    await updateGameAdminHandler({
      input: { id, mods: 8 },
      context: context(),
    });
    await expect(
      pool.query(
        `UPDATE game_audits SET changes=changes-'mods' WHERE id=(
      SELECT audit_id FROM game_modifications WHERE object_id=$1 AND field='mods')`,
        [id]
      )
    ).rejects.toThrow('Cannot rewrite');
  });

  it('rejects redirecting a field to another object’s audit', async () => {
    const [first, second] = tree.gameIds;
    for (const id of [first!, second!])
      await updateGameAdminHandler({
        input: { id, mods: 8 },
        context: context(),
      });
    await expect(
      pool.query(
        `UPDATE game_modifications SET audit_id=(
       SELECT audit_id FROM game_modifications WHERE object_id=$1 AND field='mods')
       WHERE object_id=$2 AND field='mods'`,
        [second, first]
      )
    ).rejects.toThrow('Edit the owning object');
  });

  it('rolls back the correction and audit together', async () => {
    const id = tree.matchIds[0]!;
    await expect(
      updateMatchAdminHandler({
        input: { id, name: 'Never committed' },
        context: { ...context(), db: rolledBackTransactions(db) },
      })
    ).rejects.toThrow('transaction rolled back');
    const m = await db.query.matches.findFirst({
      where: eq(schema.matches.id, id),
      with: { modifications: true, matchAudits: true },
    });
    expect(m!.modifications).toEqual([]);
    expect(m!.matchAudits).toHaveLength(1);
  });
});
