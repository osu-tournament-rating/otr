import { test, expect, type Page } from '@playwright/test';
import { BUILD_ID, BUILD_ID_HEADER } from '../lib/build-id';
import { createOrpcClientForRole } from './fixtures/orpc';
import { STORAGE_STATE } from './fixtures/auth';

const path = '/admin/rosters';
const limitPath = '/rpc/admin/updateRosterLimit';
const limitData = {
  json: { tournamentId: 1, revision: 'f'.repeat(64), maximum: 3 },
};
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
        const limit = await page.request.post(limitPath, {
          headers,
          data: limitData,
        });
        expect(limit.status()).toBe(role === 'visitor' ? 401 : 403);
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
    test('allows adjusting a proposed split in a merged match before it is saved', async ({
      page,
    }) => {
      const revision = 'b'.repeat(64),
        matchId = 82;
      const game = (id: number, a: number, b: number) => ({
        id,
        teamType: 2,
        scores: [a, b].map((playerId, i) => ({
          playerId,
          score: i ? 1000 : 9000,
          username: 'P' + playerId,
          team: i + 1,
        })),
      });
      await page.route('**/rpc/admin/listRosterIssues*', (r) =>
        r.fulfill({
          json: {
            json: [
              {
                matchId,
                name: 'Merge',
                tournamentId: 1,
                tournamentName: 'Test tournament',
                status: 4,
                reason: 'merge',
              },
            ],
          },
        })
      );
      await page.route('**/rpc/matches/admin/rosterReview*', (r) =>
        r.fulfill({
          json: {
            json: {
              id: matchId,
              revision,
              name: 'Merge',
              decision: null,
              issue: 'merge',
              tournamentStatus: 4,
              status: 4,
              supported: true,
              locked: false,
              inference: {
                status: 'tournament',
                sides: [
                  [1, 3],
                  [2, 4],
                ],
                orientations: [0, 0],
              },
              games: [
                game(1, 1, 2),
                game(2, 3, 4),
                { ...game(3, 1, 2), teamType: 0 },
              ],
            },
          },
        })
      );
      await page.route('**/rpc/matches/admin/resolveRoster*', (r) =>
        r.fulfill({ json: { json: { changed: true } } })
      );
      await page.setViewportSize({ width: 320, height: 720 });
      await page.goto(path);
      await page
        .getByRole('button', { name: 'Resolve rosters for Merge' })
        .click();
      const d = page.getByRole('dialog', { name: 'Resolve rosters' });
      await expect(d.getByRole('status')).toContainText('Team 1 wins 3 to 0');
      await page.evaluate(() => document.fonts.ready);
      const overflow = await d
        .locator('[data-slot="dialog-body"]')
        .evaluate((body) => body.scrollWidth - body.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await expect(
        d.getByText('Inferred across matches', { exact: true })
      ).toBeInViewport({ ratio: 1 });
      const adjust = d.getByRole('button', { name: 'Adjust teams' });
      await expect(adjust).toBeVisible();
      await adjust.click();
      await d.getByRole('combobox', { name: 'Team for P3' }).click();
      await page.getByRole('option', { name: 'Team 2' }).click();
      await expect(d.getByRole('status')).toContainText('Team 1 wins 2 to 1');
      const request = page.waitForRequest(
        '**/rpc/matches/admin/resolveRoster*'
      );
      await d.getByRole('button', { name: 'Save rosters' }).click();
      expect((await request).postDataJSON().json).toEqual({
        revision,
        matchId,
        sides: [
          [1, 4],
          [2, 3],
        ],
      });
    });
    test('opens a conflicting game from the roster editor on the same match page', async ({
      page,
    }) => {
      const { TEST_MATCH_ID } = await import('./fixtures/test-config');
      const fixture = await createOrpcClientForRole('admin').matches.get({
        id: TEST_MATCH_ID,
        keyType: 'otr',
      });
      expect(fixture.games.length).toBeGreaterThan(0);
      const gameId = fixture.games.at(-1)!.id;
      await page.route('**/rpc/matches/admin/rosterReview*', (route) => {
        const scores = [1, 2, 3].map((playerId) => ({
          playerId,
          score: 1234,
          username: 'P' + playerId,
          team: 0,
        }));
        return route.fulfill({
          json: {
            json: {
              id: TEST_MATCH_ID,
              revision: 'a'.repeat(64),
              name: 'Fixture',
              supported: true,
              locked: false,
              games: [{ id: gameId, teamType: 0, scores }],
              conflict: { gameId, related: [] },
              inference: { status: 'invalid', sides: null },
            },
          },
        });
      });
      await page.goto('/matches/' + TEST_MATCH_ID);
      const menu = page
        .getByTestId('match-admin-menu')
        .filter({ visible: true })
        .first();
      await menu.click();
      await page.getByText('Resolve rosters', { exact: true }).click();
      const d = page.getByRole('dialog', { name: 'Resolve rosters' });
      await d.getByRole('link', { name: 'game #' + gameId }).click();
      await expect(page).toHaveURL(new RegExp('gameId=' + gameId + '$'));
      await expect(d).toHaveCount(0);
      await expect(page.locator('#game-' + gameId)).toBeInViewport();
    });
    test.describe('conflicting opponents', () => {
      const matchId = 83;
      const open = async (page: Page, pairs: number[][]) => {
        await page.route('**/rpc/admin/listRosterIssues*', (r) =>
          r.fulfill({
            json: {
              json: [
                {
                  matchId,
                  name: 'Conflict',
                  tournamentId: 1,
                  tournamentName: 'Test tournament',
                  status: 4,
                  reason: 'statistics',
                },
              ],
            },
          })
        );
        await page.route('**/rpc/matches/admin/rosterReview*', (r) =>
          r.fulfill({
            json: {
              json: {
                id: matchId,
                revision: 'c'.repeat(64),
                name: 'Conflict',
                decision: null,
                issue: 'statistics',
                tournamentStatus: 4,
                status: 4,
                supported: true,
                locked: false,
                inference: { status: 'invalid', sides: null },
                conflict: { related: [] },
                games: pairs.map((ids, i) => ({
                  id: i + 1,
                  teamType: 0,
                  scores: ids.map((playerId) => ({
                    playerId,
                    score: 765432,
                    username: 'P' + playerId,
                    team: 0,
                  })),
                })),
              },
            },
          })
        );
        await page.goto(path);
        await page
          .getByRole('button', { name: 'Resolve rosters for Conflict' })
          .click();
        return page.getByRole('dialog', { name: 'Resolve rosters' });
      };
      test('shows the likely teams and every game between teammates together', async ({
        page,
      }) => {
        await page.setViewportSize({ width: 320, height: 720 });
        const d = await open(page, [
          [1, 3],
          [4, 3],
          [2, 4],
          [1, 4],
          [2, 1],
          [2, 3],
          [1, 3],
          [2, 4],
          [1, 4],
          [2, 3],
        ]);
        await expect(d).toContainText(
          "2 of 10 games don't fit two fixed teams."
        );
        const conflicts = d.getByRole('table', { name: 'Conflicting games' });
        const cells = (game: number) =>
          conflicts
            .getByRole('row')
            .filter({ has: page.getByRole('link', { name: 'Game #' + game }) })
            .getByRole('cell');
        await expect(conflicts.getByRole('link')).toHaveText([
          'Game #2',
          'Game #5',
        ]);
        await expect(cells(2).nth(1)).toContainText('No value');
        await expect(cells(2).nth(2)).toContainText(/P4\s*P3/);
        await expect(cells(5).nth(1)).toContainText(/P2\s*P1/);
        await expect(cells(5).nth(2)).toContainText('No value');
        await d.getByText('8 other games', { exact: true }).click();
        await expect(
          d.getByRole('table', { name: 'Other games' }).getByRole('link')
        ).toHaveText([1, 3, 4, 6, 7, 8, 9, 10].map((id) => 'Game #' + id));
        await expect(d).not.toContainText('765,432');
        const overflow = await d
          .locator('[data-slot="dialog-body"]')
          .evaluate((body) => body.scrollWidth - body.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
      });
      test('names no teams when any of the games could be wrong', async ({
        page,
      }) => {
        const d = await open(page, [
          [1, 2],
          [2, 3],
          [3, 1],
        ]);
        await expect(d).toContainText('At least 1 must be wrong.');
        await expect(
          d.getByRole('table', { name: 'Conflicting games' }).getByRole('link')
        ).toHaveCount(3);
        await expect(d.getByText('Likely teams')).toHaveCount(0);
      });
    });
    test('sets a roster limit from the scoped view and shows active teammates', async ({
      page,
    }) => {
      let maximum: number | null = null;
      await page.route('**/rpc/admin/listRosterIssues*', (route) =>
        route.fulfill({ json: { json: [] } })
      );
      await page.route('**/rpc/admin/getTournamentRosters*', (route) =>
        route.fulfill({
          json: {
            json: {
              id: 1,
              name: 'Pairs',
              revision: limitData.json.revision,
              maximum,
              activePlayers: 3,
              series: 1,
              resolved: 1,
              groups: [
                [
                  { id: 10, username: 'Alice' },
                  { id: 11, username: 'Bob' },
                ],
                [{ id: 12, username: 'Cara' }],
              ],
            },
          },
        })
      );
      await page.route('**/rpc/admin/updateRosterLimit*', (route) => {
        maximum = route.request().postDataJSON().json.maximum;
        return route.fulfill({ json: { json: { changed: true } } });
      });
      await page.goto(path + '?tournamentId=1');
      const field = page.getByRole('spinbutton', {
        name: 'Maximum roster size',
      });
      await expect(field).toHaveValue('');
      const help = page.getByRole('button', {
        name: 'About maximum roster size',
      });
      await help.hover();
      await expect(page.getByRole('tooltip')).toContainText('tournament rules');
      await page.getByText('1 teammate group', { exact: true }).click();
      await expect(page.getByRole('link', { name: 'Alice' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Bob' })).toBeVisible();
      await field.fill('3');
      const request = page.waitForRequest('**/rpc/admin/updateRosterLimit*');
      await page.getByRole('button', { name: 'Save limit' }).click();
      expect((await request).postDataJSON()).toEqual(limitData);
      await expect(
        page.getByRole('button', { name: 'Save limit' })
      ).toBeDisabled();
      await page.reload();
      await expect(field).toHaveValue('3');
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
      const limit = await request.post(limitPath, {
        data: limitData,
        headers: {
          origin: new URL(baseURL!).origin,
          [BUILD_ID_HEADER]: 'outdated',
        },
      });
      expect(limit.status()).toBe(412);
    });
  });
});
