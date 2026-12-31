import { describe, expect, test } from 'bun:test';

import {
  MAX_SUBMISSION_IDS,
  TournamentSubmissionInputSchema,
  tournamentSubmissionFormSchema,
} from '../tournamentSubmission';

const sequentialIds = (count: number) =>
  Array.from({ length: count }, (_, index) => index + 1);

const submission = (ids: number[], beatmapIds: number[]) => ({
  name: 'Test Tournament',
  abbreviation: 'TT',
  forumUrl: 'https://osu.ppy.sh/community/forums/topics/1',
  ruleset: 0,
  rankRangeLowerBound: 1,
  lobbySize: 2,
  ids,
  beatmapIds,
});

const issuePaths = (result: {
  error?: { issues: { path: PropertyKey[] }[] };
}) => result.error?.issues.map((issue) => issue.path.join('.')) ?? [];

describe.each([
  ['input schema', TournamentSubmissionInputSchema],
  ['form schema', tournamentSubmissionFormSchema],
] as const)('%s id limits', (_, schema) => {
  test('accepts the maximum number of match and beatmap ids', () => {
    const result = schema.safeParse(
      submission(
        sequentialIds(MAX_SUBMISSION_IDS),
        sequentialIds(MAX_SUBMISSION_IDS)
      )
    );

    expect(issuePaths(result)).toEqual([]);
  });

  test('rejects one match id over the maximum', () => {
    const result = schema.safeParse(
      submission(sequentialIds(MAX_SUBMISSION_IDS + 1), [])
    );

    expect(issuePaths(result)).toContain('ids');
  });

  test('rejects one beatmap id over the maximum', () => {
    const result = schema.safeParse(
      submission([1], sequentialIds(MAX_SUBMISSION_IDS + 1))
    );

    expect(issuePaths(result)).toContain('beatmapIds');
  });
});

const issueMessages = (
  result: { error?: { issues: { path: PropertyKey[]; message: string }[] } },
  path: string
) =>
  result.error?.issues
    .filter((issue) => issue.path.join('.') === path)
    .map((issue) => issue.message) ?? [];

describe('match links on the submission form', () => {
  const parse = (ids: string[], isLazer: boolean) =>
    tournamentSubmissionFormSchema.safeParse({
      ...submission([], []),
      ids,
      isLazer,
    });

  test.each([
    ['multiplayer/rooms/123', true],
    ['multiplayer/rooms/123/events', true],
    ['community/matches/123', false],
    ['mp/123', false],
  ] as const)(
    'requires the matching client for %s alongside numeric IDs',
    (path, isLazer) => {
      const ids = ['42', ` https://osu.ppy.sh/${path} `];
      expect(parse(ids, isLazer).data).toMatchObject({
        ids: [42, 123],
        isLazer,
      });
      expect(issuePaths(parse(ids, !isLazer))).toContain('ids');
    }
  );

  test('rejects mixed room and stable links for either client', () => {
    const ids = [
      'https://osu.ppy.sh/mp/123',
      'https://osu.ppy.sh/multiplayer/rooms/456',
    ];
    for (const isLazer of [true, false]) {
      expect(issueMessages(parse(ids, isLazer), 'ids')).toEqual([
        'Matches cannot mix stable match links and lazer room links',
      ]);
    }
  });

  test('flags a room link with the default client even when other fields are missing', () => {
    const result = tournamentSubmissionFormSchema.safeParse({
      ids: ['https://osu.ppy.sh/multiplayer/rooms/123'],
    });
    expect(issueMessages(result, 'ids')).toEqual([
      'Lazer room links require "Played on osu!lazer" to be checked',
    ]);
  });
});

describe.each([
  ['input schema', TournamentSubmissionInputSchema],
  ['form schema', tournamentSubmissionFormSchema],
] as const)('%s messages', (_, schema) => {
  test('states the match and beatmap limits with separators', () => {
    const result = schema.safeParse(
      submission(
        sequentialIds(MAX_SUBMISSION_IDS + 1),
        sequentialIds(MAX_SUBMISSION_IDS + 1)
      )
    );

    expect(issueMessages(result, 'ids')).toContain(
      'Matches cannot exceed 1,000'
    );
    expect(issueMessages(result, 'beatmapIds')).toContain(
      'Beatmaps cannot exceed 1,000'
    );
  });

  test('names the forum post URL, with one message per failure', () => {
    const empty = schema.safeParse({ ...submission([1], []), forumUrl: '  ' });
    const elsewhere = schema.safeParse({
      ...submission([1], []),
      forumUrl: 'https://example.com/topic/1',
    });

    // The form shows the last message it sets for a field, so an empty field
    // must not also report the source rule.
    expect(issueMessages(empty, 'forumUrl')).toEqual([
      'Forum post URL is required',
    ]);
    expect(issueMessages(elsewhere, 'forumUrl')).toEqual([
      "Forum post URL must be from osu.ppy.sh forums or the osu! wiki's tournaments section",
    ]);
  });

  test('asks for a whole-number rank restriction of at least 1', () => {
    const fraction = schema.safeParse({
      ...submission([1], []),
      rankRangeLowerBound: 1000.5,
    });
    const zero = schema.safeParse({
      ...submission([1], []),
      rankRangeLowerBound: 0,
    });
    const notANumber = schema.safeParse({
      ...submission([1], []),
      rankRangeLowerBound: Number.NaN,
    });

    expect(issueMessages(fraction, 'rankRangeLowerBound')).toEqual([
      'Rank restriction must be a whole number',
    ]);
    expect(issueMessages(zero, 'rankRangeLowerBound')).toEqual([
      'Rank restriction must be at least 1',
    ]);
    expect(issueMessages(notANumber, 'rankRangeLowerBound')).toEqual([
      'Rank restriction must be a whole number',
    ]);
  });

  test('says which required choice is missing', () => {
    const result = schema.safeParse({
      ...submission([1], []),
      ruleset: undefined,
      rankRangeLowerBound: undefined,
      lobbySize: undefined,
    });

    expect(issueMessages(result, 'ruleset')).toEqual(['Ruleset is required']);
    expect(issueMessages(result, 'rankRangeLowerBound')).toEqual([
      'Rank restriction is required',
    ]);
    expect(issueMessages(result, 'lobbySize')).toEqual([
      'Lobby size is required',
    ]);
  });

  test('keeps the lobby size bounds', () => {
    const result = schema.safeParse({ ...submission([1], []), lobbySize: 9 });

    expect(issueMessages(result, 'lobbySize')).toEqual([
      'Lobby size cannot exceed 8',
    ]);
  });
});

describe.each([
  ['input schema', TournamentSubmissionInputSchema],
  ['form schema', tournamentSubmissionFormSchema],
] as const)('%s 1v1 team size', (_, schema) => {
  const duel = { ...submission([1], []), lobbySize: 1 };

  test('requires a team size only for 1v1', () => {
    expect(issueMessages(schema.safeParse(duel), 'maxRosterSize')).toEqual([
      'Team size is required',
    ]);
    expect(schema.safeParse(submission([1], [])).success).toBe(true);
  });

  test('keeps team sizes from one through three', () => {
    for (const maxRosterSize of [1, 2, 3]) {
      expect(schema.parse({ ...duel, maxRosterSize }).maxRosterSize).toBe(
        maxRosterSize
      );
    }
  });

  test('limits 1v1 teams to three players', () => {
    expect(
      issueMessages(
        schema.safeParse({ ...duel, maxRosterSize: 4 }),
        'maxRosterSize'
      )
    ).toEqual(['Team size cannot exceed 3 for 1v1 tournaments']);
    expect(
      schema.safeParse({ ...submission([1], []), maxRosterSize: 4 }).success
    ).toBe(true);
  });

  test.each([0, -1, 1.5])(
    'rejects an invalid team size of %d',
    (maxRosterSize) => {
      expect(
        issuePaths(schema.safeParse({ ...duel, maxRosterSize }))
      ).toContain('maxRosterSize');
    }
  );
});
