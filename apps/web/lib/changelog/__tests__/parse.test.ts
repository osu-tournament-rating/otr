import { describe, expect, it } from 'bun:test';

import {
  buildChangelog,
  changelogAreas,
  parseReleaseBody,
  tokenizeChangelogText,
} from '@/lib/changelog/parse';

const release = (tag: string, changelog: string) => ({
  tag,
  body: `https://github.com/o/r/pull/1\n\nProcessor image: o/p:${tag}\n\n\n## Changelog\n\n${changelog}\n`,
});

const line = (text: string) => ({ text, items: [] });

describe('changelogAreas', () => {
  it.each([
    ['Fixed the order of admin notes on match pages.', ['website']],
    ['Stopped the osu! API from overwriting beatmaps.', ['website']],
    ['Linked [notes](https://example.com/API/processor).', ['website']],
    ['`GET /leaderboard` takes `includeInactive`', ['api']],
    ['Fixed the [public API](https://otr.stagec.net/spec) list.', ['api']],
    ["Improved the processor's database performance.", ['processor']],
    [
      "Fixed new players' [starting ratings](https://x.net) again",
      ['processor'],
    ],
    ['Fixed [otr-replay](https://x.net) discovery failures.', ['processor']],
    [
      'Sped up the [list](https://otr.stagec.net/beatmaps) and `GET /beatmaps`',
      ['website', 'api'],
    ],
    ['Releases no longer interrupt the site or the API', ['website', 'api']],
  ] as const)('%s', (text, areas) => {
    expect(changelogAreas(text)).toEqual([...areas]);
  });
});

describe('parseReleaseBody', () => {
  it('shows a website change on both tabs when it has API details', () => {
    const { website, api, processor } = parseReleaseBody(
      [
        '## Changelog',
        '',
        '- Marked restricted players.',
        '  - Their profiles say so.',
        '  - `GET /players/{id}` returns `restricted`',
      ].join('\n')
    );

    expect(website).toEqual([
      {
        text: 'Marked restricted players.',
        items: [line('Their profiles say so.')],
      },
    ]);
    expect(api).toEqual([
      {
        text: 'Marked restricted players.',
        items: [line('`GET /players/{id}` returns `restricted`.')],
      },
    ]);
    expect(processor).toEqual([]);
  });

  it('ends a bullet with a period when its author left it out', () => {
    const { website } = parseReleaseBody(
      '## Changelog\n\n- Fixed a\n- Fixed b.\n- Editable fields:\n- Returns "Not found."'
    );
    expect(website).toEqual([
      line('Fixed a.'),
      line('Fixed b.'),
      line('Editable fields:'),
      line('Returns "Not found."'),
    ]);
  });

  it('keeps the details of an API change with it', () => {
    const { website, api } = parseReleaseBody(
      '## Changelog\n\n- Fixed the public API:\n  - `tiers`\n  - `rulesets`'
    );

    expect(website).toEqual([]);
    expect(api).toEqual([
      {
        text: 'Fixed the public API:',
        items: [line('`tiers`.'), line('`rulesets`.')],
      },
    ]);
  });

  it('shows a change to a page and the API whole on both tabs', () => {
    const { website, api } = parseReleaseBody(
      '## Changelog\n\n- Changed [settings](https://otr.stagec.net/settings) to show an API key once\n  - Existing keys still work'
    );
    const item = {
      text: 'Changed [settings](https://otr.stagec.net/settings) to show an API key once.',
      items: [line('Existing keys still work.')],
    };

    expect(website).toEqual([item]);
    expect(api).toEqual([item]);
  });

  it('reads the older format, where a heading names the API', () => {
    const { website, api } = parseReleaseBody(
      [
        '## 2026.08.16',
        '### Breaking API Changes',
        '- Removed match lists.',
        '### Added',
        '- Redesigned beatmap pages.',
        '    - Charts.',
        '        - Mod chart.',
      ].join('\r\n')
    );

    expect(api).toEqual([line('Removed match lists.')]);
    expect(website).toEqual([
      {
        text: 'Redesigned beatmap pages.',
        items: [{ text: 'Charts.', items: [line('Mod chart.')] }],
      },
    ]);
  });
});

describe('buildChangelog', () => {
  it("puts a day's releases together, the latest first", () => {
    const days = buildChangelog([
      release('2026.10.18.9', '- Ninth.'),
      release('2026.10.18', '- First.'),
      release('2026.10.19', '- Next day.'),
      release('2026.10.18.10', '- Tenth.'),
    ]);

    expect(days.map((day) => [day.date, day.website])).toEqual([
      ['2026-10-19', [line('Next day.')]],
      ['2026-10-18', [line('Tenth.'), line('Ninth.'), line('First.')]],
    ]);
  });

  it('shows a change once when two releases of a day carry it', () => {
    const [day] = buildChangelog([
      release('2026.10.19.1', '- Updated the policy\n- Added a page'),
      release('2026.10.19.3', '- Updated the policy'),
    ]);

    expect(day.website).toEqual([
      line('Updated the policy.'),
      line('Added a page.'),
    ]);
  });

  it('leaves out days where nothing changed for users', () => {
    const days = buildChangelog([
      release('2026.11.11', '- None'),
      release('2026.11.01', '- Changed a color'),
    ]);

    expect(days.map((day) => day.date)).toEqual(['2026-11-01']);
  });
});

describe('tokenizeChangelogText', () => {
  it('splits links and code, and keeps site links on the current site', () => {
    expect(
      tokenizeChangelogText(
        'Sorted [profiles](https://otr.stagec.net/players/440?ruleset=1) by `rating`, see [`docs`](https://docs.otr.stagec.net/a).'
      )
    ).toEqual([
      { kind: 'text', text: 'Sorted ' },
      {
        kind: 'link',
        text: 'profiles',
        href: '/players/440?ruleset=1',
        external: false,
      },
      { kind: 'text', text: ' by ' },
      { kind: 'code', text: 'rating' },
      { kind: 'text', text: ', see ' },
      {
        kind: 'link',
        text: 'docs',
        href: 'https://docs.otr.stagec.net/a',
        external: true,
      },
      { kind: 'text', text: '.' },
    ]);
  });

  it.each([
    'See [this](javascript:alert(1)).',
    'See [this](https://%zz/) page.',
  ])('leaves a link it cannot open as text: %s', (text) => {
    expect(tokenizeChangelogText(text)).toEqual([{ kind: 'text', text }]);
  });
});
