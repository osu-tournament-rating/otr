import { randomInt } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { Ruleset } from '@otr/core/osu';

import { STORAGE_STATE } from './fixtures/auth';
import { createOrpcClientForRole } from './fixtures/orpc';

test('only admins can subscribe to the queue feed', async ({
  browser,
  baseURL,
}) => {
  for (const role of ['admin', 'user', 'anonymous'] as const) {
    const page = await browser.newPage({
      baseURL,
      storageState: role === 'anonymous' ? undefined : STORAGE_STATE[role],
    });
    await page.goto('/api/health');
    const result = await page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          const socket = new WebSocket('/live/jobs');
          socket.onmessage = (event) => {
            resolve(
              JSON.parse(event.data).some(
                (row: { queue: string }) => row.queue === 'data.osu'
              )
                ? 'snapshot'
                : 'missing queue'
            );
            socket.close();
          };
          socket.onerror = () => resolve('refused');
        })
    );
    await page.close();
    expect(result, role).toBe(role === 'admin' ? 'snapshot' : 'refused');
  }
});

test('a submission fills the queue and cancelling its fetch stops the spinner', async ({
  page,
  browser,
  baseURL,
}) => {
  // The e2e stack runs without a worker. Only this test changes the new job.
  const osuId = randomInt(1_500_000_000, 1_900_000_000);
  const client = createOrpcClientForRole('admin');
  const dashboard = await browser.newPage({
    baseURL,
    storageState: STORAGE_STATE.admin,
  });
  await dashboard.goto('/admin/jobs');
  await expect(dashboard.getByText('Live', { exact: true })).toBeVisible();
  const queued = dashboard
    .getByRole('row')
    .filter({ hasText: 'osu! fetches' })
    .getByRole('cell')
    .nth(1);
  const initial = Number((await queued.innerText()).replaceAll(',', ''));
  const { id } = await client.tournaments.submit({
    name: 'Live fetch ' + osuId,
    abbreviation: 'LF',
    lobbySize: 2,
    rankRangeLowerBound: 1,
    ruleset: Ruleset.Osu,
    forumUrl: 'https://osu.ppy.sh/wiki/en/Tournaments/Live_' + osuId,
    ids: [osuId],
    beatmapIds: [],
    isLazer: false,
    rejectionReason: 0,
  });
  await expect(queued).toHaveText((initial + 1).toLocaleString('en-US'));
  const { jobs } = await client.admin.jobs.list({ tournamentId: id });
  const job = jobs.find((row) => row.payload.osuMatchId === osuId);
  expect(job).toBeTruthy();
  await page.goto('/tournaments/' + id);
  await expect(
    page.getByTestId('tournament-progress').getByText('Live', { exact: true })
  ).toBeVisible();
  const row = page.getByTestId('tournament-match-row');
  await expect(row.getByRole('img', { name: 'Fetching match' })).toBeVisible();
  await expect(
    page.getByRole('progressbar', { name: 'Matches processed' })
  ).toHaveAttribute('aria-valuenow', '0');
  await client.admin.jobs.cancel({ ids: [job!.id] });
  await expect(queued).toHaveText(initial.toLocaleString('en-US'));
  await dashboard.close();
  await expect(row.getByText('Stalled')).toBeVisible();
  await expect(row.getByRole('img', { name: 'Fetching match' })).toHaveCount(0);
});
