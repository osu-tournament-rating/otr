import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { call } from '@orpc/server';
import { inArray } from 'drizzle-orm';

import { tournaments } from '@otr/core/db/schema';
import { Ruleset } from '@otr/core/osu';
import {
  TOURNAMENT_LIST_PARAMS,
  toTournamentListRequest,
} from '@/app/tournaments/list-params';
import { parseListState } from '@/lib/kit/lists/params';

import { listTournamentsPage } from '../tournamentsProcedures';
import { createTestDb, testDatabaseUrl } from './test-utils';

const stable = 'ZzClient Cup Stable';
const lazer = 'ZzClient Cup Lazer';

// The CI checks job and apps/scripts/otr test provide the disposable database.
describe.skipIf(!testDatabaseUrl)('tournament client filter', () => {
  const { db, pool } = createTestDb(testDatabaseUrl!);
  const remove = () =>
    db.delete(tournaments).where(inArray(tournaments.name, [stable, lazer]));

  beforeAll(async () => {
    await remove();
    const common = {
      rankRangeLowerBound: 1,
      ruleset: Ruleset.Osu,
      lobbySize: 1,
    };
    await db.insert(tournaments).values([
      {
        ...common,
        name: stable,
        abbreviation: 'ZZCS',
        forumUrl: 'https://osu.ppy.sh/community/forums/topics/990000401',
        isLazer: false,
      },
      {
        ...common,
        name: lazer,
        abbreviation: 'ZZCL',
        forumUrl: 'https://osu.ppy.sh/community/forums/topics/990000402',
        isLazer: true,
      },
    ]);
  });

  afterAll(async () => {
    await remove();
    await pool.end();
  });

  it('filters the rows and total by client and includes both by default', async () => {
    const browse = async (client?: string) => {
      const state = parseListState(TOURNAMENT_LIST_PARAMS, {
        q: 'ZzClient',
        client,
      });
      const page = await call(
        listTournamentsPage,
        toTournamentListRequest(state, []),
        {
          context: { db, headers: new Headers() },
        }
      );
      return {
        names: page.items.map((item) => item.name).sort(),
        total: page.totalCount,
      };
    };

    expect(await browse()).toEqual({ names: [lazer, stable], total: 2 });
    expect(await browse('stable')).toEqual({ names: [stable], total: 1 });
    expect(await browse('lazer')).toEqual({ names: [lazer], total: 1 });
  });
});
