import { test, expect } from '@playwright/test';
import { BUILD_ID, BUILD_ID_HEADER } from '../lib/build-id';
import { STORAGE_STATE } from './fixtures/auth';

const path = '/admin/rosters';
const mutation = '/rpc/matches/admin/resolveRoster';
const data = { json: { matchId: 1, revision: '0'.repeat(64), sides: null } };
test.describe('Roster review', () => {
  for (const role of ['visitor', 'user'] as const) {
    test.describe(role, () => {
      test.use({
        storageState:
          role === 'visitor'
            ? { cookies: [], origins: [] }
            : STORAGE_STATE.user,
      });
      test('cannot read the queue or change a decision', async ({
        page,
        baseURL,
      }) => {
        await page.goto(path);
        await expect(page).toHaveURL(/\/unauthorized/);
        const headers = {
          origin: new URL(baseURL!).origin,
          [BUILD_ID_HEADER]: BUILD_ID,
        };
        const response = await page.request.post(
          '/rpc/admin/listRosterIssues',
          { headers, data: { json: {} } }
        );
        expect(response.status()).toBe(role === 'visitor' ? 401 : 403);
        const write = await page.request.post(mutation, { headers, data });
        expect(write.status()).toBe(role === 'visitor' ? 401 : 403);
      });
    });
  }
  test.describe('admin', () => {
    test.use({ storageState: STORAGE_STATE.admin });
    test('can read a scoped queue and return to all tournaments', async ({
      page,
    }) => {
      await page.goto(path + '?tournamentId=2147483647');
      await expect(
        page.getByText('No unresolved matches', { exact: true })
      ).toBeVisible();
      const response = page.waitForResponse((r) =>
        r.url().includes('/admin/listRosterIssues')
      );
      await page.getByRole('link', { name: 'All tournaments' }).click();
      expect((await response).ok()).toBe(true);
      await expect(page).toHaveURL(/\/admin\/rosters$/);
      await expect(
        page.getByRole('heading', { name: 'Unresolved matches' })
      ).toBeVisible();
    });
    test('previews both assignments, saves the chosen sides and removes the match from the queue', async ({
      page,
    }) => {
      // The preview database changes daily. Supply two disconnected pairs
      // and inspect the actual write sent by the client.
      const matchId = 81,
        revision = 'a'.repeat(64);
      const game = (id: number, a: number, b: number) => ({
        id,
        teamType: 0,
        scores: [a, b].map((playerId, i) => ({
          playerId,
          score: i ? 1000 : 9000,
          username: 'P' + playerId,
          team: 0,
        })),
      });
      let saved = false;
      await page.route('**/rpc/admin/listRosterIssues*', (route) =>
        route.fulfill({
          json: {
            json: saved
              ? []
              : [
                  {
                    matchId,
                    name: 'Test match',
                    tournamentId: 1,
                    tournamentName: 'Test tournament',
                    status: 4,
                    reason: 'statistics',
                  },
                ],
          },
        })
      );
      await page.route('**/rpc/matches/admin/rosterReview*', (route) =>
        route.fulfill({
          json: {
            json: {
              id: matchId,
              name: 'Test match',
              revision,
              decision: null,
              issue: 'statistics',
              tournamentStatus: 4,
              status: 4,
              locked: false,
              supported: true,
              games: [game(1, 1, 2), game(2, 3, 4)],
            },
          },
        })
      );
      await page.route('**/rpc/matches/admin/resolveRoster*', (route) => {
        saved = true;
        return route.fulfill({ json: { json: { changed: true } } });
      });
      await page.goto(path);
      await page
        .getByRole('button', { name: 'Resolve rosters for Test match' })
        .click();
      const dialog = page.getByRole('dialog', { name: 'Resolve rosters' });
      const save = dialog.getByRole('button', { name: 'Save rosters' });
      await expect(save).toBeDisabled();
      const choose = dialog.getByRole('combobox', { name: 'Team for P3' });
      await choose.click();
      await page.getByRole('option', { name: 'Team 2' }).click();
      await expect(dialog.getByRole('status')).toContainText('Draw');
      await choose.click();
      await page.getByRole('option', { name: 'Team 1' }).click();
      await expect(dialog.getByRole('status')).toContainText('Team 1 wins');
      await expect(save).toBeEnabled();
      const request = page.waitForRequest(
        '**/rpc/matches/admin/resolveRoster*'
      );
      await save.click();
      expect((await request).postDataJSON().json).toEqual({
        matchId,
        revision,
        sides: [
          [1, 3],
          [2, 4],
        ],
      });
      await expect(
        page.getByText('No unresolved matches', { exact: true })
      ).toBeVisible();
    });
    test('cannot save a decision from a stale release', async ({
      request,
      baseURL,
    }) => {
      const response = await request.post(mutation, {
        data,
        headers: {
          origin: new URL(baseURL!).origin,
          [BUILD_ID_HEADER]: 'outdated',
        },
      });
      expect(response.status()).toBe(412);
      expect((await response.json()).json.data.code).toBe('STALE_BUILD');
    });
  });
});
