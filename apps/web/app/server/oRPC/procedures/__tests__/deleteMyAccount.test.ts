import { describe, expect, test } from 'bun:test';
import { call, ORPCError } from '@orpc/server';
import { eq, sql } from 'drizzle-orm';

import * as schema from '@otr/core/db/schema';
import { ReportEntityType, Ruleset } from '@otr/core/osu';
import { db } from '@/lib/db';
import {
  getSession,
  useFakeOsuUser,
  type CookieJar,
} from '@/lib/auth/osu-sign-in.test-utils';

import { getFilterReport } from '../filteringProcedures';
import { deleteMyAccount } from '../userProcedures';

// Signing up and deleting write through DATABASE_URL, so this runs only when
// that is the disposable test database. CI points both at the same one.
const url = process.env.SEARCH_TEST_DATABASE_URL;
const enabled = !!url && process.env.DATABASE_URL === url;

describe.skipIf(!enabled)('deleting your account', () => {
  const osuUser = useFakeOsuUser();

  const signIn = async () => {
    const { cookies } = await osuUser.signIn();
    const userId = (await getSession(cookies))!.user.id;
    return { cookies, userId };
  };

  const deleteAs = (cookies: CookieJar) =>
    call(deleteMyAccount, undefined, {
      context: {
        headers: new Headers({
          cookie: [...cookies]
            .map(([name, value]) => `${name}=${value}`)
            .join('; '),
        }),
      },
    }).catch((error: unknown) => error);

  const authUserExists = async (userId: string) =>
    (await db.$count(schema.auth_users, eq(schema.auth_users.id, userId))) > 0;

  test('asks a player who logged in over a day ago to log in again', async () => {
    const { cookies, userId } = await signIn();
    await db
      .update(schema.auth_sessions)
      .set({ createdAt: sql`now() - interval '2 days'` })
      .where(eq(schema.auth_sessions.userId, userId));

    const error = await deleteAs(cookies);

    expect(error).toBeInstanceOf(ORPCError);
    expect(error).toMatchObject({
      code: 'FORBIDDEN',
      message:
        'Deleting your account needs a log in from the last day. Log out and log back in, then try again.',
      data: { code: 'SESSION_NOT_FRESH' },
    });
    expect(await authUserExists(userId)).toBe(true);
  });

  test('deletes the account of a player who just logged in', async () => {
    const { cookies, userId } = await signIn();

    expect(await deleteAs(cookies)).toEqual({ success: true });
    expect(await authUserExists(userId)).toBe(false);
  });

  test('keeps the public filter report, results and submission history under the player ID', async () => {
    const { cookies, userId } = await signIn();
    const { playerId } = (await getSession(cookies))!.user;
    const user = await db.query.users.findFirst({
      where: eq(schema.users.playerId, playerId),
    });
    const [report] = await db
      .insert(schema.filterReports)
      .values({
        userId: user!.id,
        ruleset: Ruleset.Osu,
        minRating: 1500,
        playersPassed: 1,
        playersFailed: 0,
      })
      .returning();
    const [tournament] = await db
      .insert(schema.tournaments)
      .values({
        submittedByUserId: user!.id,
        name: osuUser.username,
        abbreviation: 'RET',
        forumUrl: 'https://osu.ppy.sh/community/forums/topics/123',
        rankRangeLowerBound: 1,
        ruleset: Ruleset.Osu,
        lobbySize: 2,
      })
      .returning();
    const [match] = await db
      .insert(schema.matches)
      .values({
        tournamentId: tournament!.id,
        osuId: osuUser.osuId,
        submittedByUserId: user!.id,
      })
      .returning();
    const [dataReport] = await db
      .insert(schema.dataReports)
      .values({
        entityType: ReportEntityType.Tournament,
        entityId: tournament!.id,
        reporterUserId: user!.id,
        suggestedChanges: {},
        justification: 'Fix tournament name',
      })
      .returning();

    try {
      await db.insert(schema.filterReportPlayers).values({
        filterReportId: report!.id,
        playerId,
        currentRating: 1650,
        isSuccess: true,
        failureReason: 0,
      });
      const read = () =>
        call(
          getFilterReport,
          { id: report!.id },
          {
            context: { headers: new Headers() },
          }
        );
      const before = await read();
      expect(before.response.filteringResults).toMatchObject([
        { osuId: osuUser.osuId, currentRating: 1650, isSuccess: true },
      ]);

      expect(await deleteAs(cookies)).toEqual({ success: true });
      expect(await authUserExists(userId)).toBe(false);
      expect(await db.$count(schema.users, eq(schema.users.id, user!.id))).toBe(
        0
      );
      expect(await read()).toEqual(before);

      const history = await db.query.submissionHistory.findMany({
        where: eq(schema.submissionHistory.playerId, playerId),
        columns: { source: true, submissionId: true },
        orderBy: schema.submissionHistory.source,
      });
      expect(history).toEqual([
        { source: 'data_reports', submissionId: dataReport!.id },
        { source: 'filter_reports', submissionId: report!.id },
        { source: 'matches', submissionId: match!.id },
        { source: 'tournaments', submissionId: tournament!.id },
      ]);
    } finally {
      await db
        .delete(schema.filterReports)
        .where(eq(schema.filterReports.id, report!.id));
      await db
        .delete(schema.dataReports)
        .where(eq(schema.dataReports.id, dataReport!.id));
      await db
        .delete(schema.tournaments)
        .where(eq(schema.tournaments.id, tournament!.id));
    }
  });
});
