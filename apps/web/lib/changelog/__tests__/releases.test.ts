import { describe, expect, it } from 'bun:test';

import {
  createChangelogSource,
  RELEASES_REFRESH_MS,
} from '@/lib/changelog/releases';

const release = (tag: string, change: string) => ({
  tag_name: tag,
  body: `## Changelog\n\n- ${change}\n`,
});

/** A GitHub stand-in: answers from `pages`, with a 304 while `etag` holds. */
function setup(pages: ReturnType<typeof release>[][]) {
  const github = { pages, etag: '"1"', down: false };
  const requests: number[] = [];
  const errors: unknown[] = [];
  let time = 0;

  const list = createChangelogSource({
    now: () => time,
    onError: (error) => errors.push(error),
    fetch: async (url, init) => {
      const page = Number(new URL(url).searchParams.get('page'));
      requests.push(page);
      if (github.down) return new Response('rate limited', { status: 403 });
      const known = new Headers(init.headers).get('if-none-match');
      if (known === github.etag) return new Response(null, { status: 304 });
      return Response.json(github.pages[page - 1] ?? [], {
        headers: { etag: github.etag },
      });
    },
  });

  return {
    github,
    requests,
    errors,
    wait: (ms: number) => (time += ms),
    changes: async () =>
      (await list()).flatMap((day) => day.website.map((item) => item.text)),
  };
}

const first = release('2026.12.21', 'First');
const second = release('2026.12.22', 'Second');

describe('createChangelogSource', () => {
  it('shows a new release once the refresh time has passed', async () => {
    const { github, requests, wait, changes } = setup([[first]]);
    expect(await changes()).toEqual(['First.']);

    github.pages = [[second, first]];
    github.etag = '"2"';
    wait(RELEASES_REFRESH_MS - 1);
    expect(await changes()).toEqual(['First.']);
    expect(requests).toHaveLength(1);

    wait(1);
    expect(await changes()).toEqual(['Second.', 'First.']);
  });

  it('drops a release deleted on GitHub', async () => {
    const { github, wait, changes } = setup([[second, first]]);
    expect(await changes()).toEqual(['Second.', 'First.']);

    github.pages = [[second]];
    github.etag = '"2"';
    wait(RELEASES_REFRESH_MS);
    expect(await changes()).toEqual(['Second.']);
  });

  it('asks GitHub once for visitors who arrive together', async () => {
    const { requests, changes } = setup([[first]]);
    await Promise.all([changes(), changes(), changes()]);
    expect(requests).toEqual([1]);
  });

  it('keeps the changelog when nothing changed and when GitHub fails', async () => {
    const { github, errors, wait, changes } = setup([[first]]);
    await changes();

    wait(RELEASES_REFRESH_MS);
    expect(await changes()).toEqual(['First.']);
    expect(errors).toHaveLength(0);

    github.down = true;
    wait(RELEASES_REFRESH_MS);
    expect(await changes()).toEqual(['First.']);
    expect(errors).toHaveLength(1);
  });

  it('throws while it has never loaded, then recovers', async () => {
    const { github, requests, wait, changes } = setup([[first]]);
    github.down = true;
    await expect(changes()).rejects.toThrow();
    await expect(changes()).rejects.toThrow();
    expect(requests).toHaveLength(1);

    github.down = false;
    wait(RELEASES_REFRESH_MS);
    expect(await changes()).toEqual(['First.']);
  });

  it('reads older pages once, and stops at the first written changelog', async () => {
    const page = Array.from({ length: 100 }, (_, index) =>
      release(`2026.10.18.${100 - index}`, `Change ${100 - index}`)
    );
    const { github, requests, wait, changes } = setup([
      page,
      [
        release('2026.10.17', 'Older'),
        release('2026.08.15', 'Generated notes'),
      ],
      [release('2026.08.14', 'Never read')],
    ]);

    const loaded = await changes();
    expect(loaded).toHaveLength(101);
    expect(loaded).not.toContain('Generated notes.');
    expect(requests).toEqual([1, 2]);

    github.pages[0] = [second, ...page.slice(0, 99)];
    github.etag = '"2"';
    wait(RELEASES_REFRESH_MS);
    expect(await changes()).toHaveLength(102);
    expect(requests).toEqual([1, 2, 1]);

    // One release deleted and one edited, with older pages still not reread.
    github.pages[0] = [release('2026.10.18.100', 'Edited'), ...page.slice(1)];
    github.etag = '"3"';
    wait(RELEASES_REFRESH_MS);
    const updated = await changes();
    expect(updated).toHaveLength(101);
    expect(updated[0]).toBe('Edited.');
    expect(updated).not.toContain('Change 100.');
    expect(updated.at(-1)).toBe('Older.');
    expect(requests).toEqual([1, 2, 1, 1]);
  });
});
