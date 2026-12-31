import { z } from 'zod';

import { Ruleset, TournamentRejectionReason } from '@otr/core/osu';
import {
  FORUM_POST_URL_REQUIRED_MESSAGE,
  FORUM_POST_URL_SOURCE_MESSAGE,
  LOBBY_SIZE_MAXIMUM_MESSAGE,
  LOBBY_SIZE_MINIMUM_MESSAGE,
  LOBBY_SIZE_REQUIRED_MESSAGE,
  RANK_RESTRICTION_MINIMUM_MESSAGE,
  RANK_RESTRICTION_REQUIRED_MESSAGE,
  RANK_RESTRICTION_WHOLE_NUMBER_MESSAGE,
  RULESET_REQUIRED_MESSAGE,
  TEAM_SIZE_MINIMUM_MESSAGE,
  TEAM_SIZE_REQUIRED_MESSAGE,
  TEAM_SIZE_WHOLE_NUMBER_MESSAGE,
  TOURNAMENT_ABBREVIATION_REQUIRED_MESSAGE,
  TOURNAMENT_NAME_REQUIRED_MESSAGE,
  matchClientMessage,
  maxBeatmapIdsMessage,
  maxMatchIdsMessage,
  maxTeamSizeMessage,
} from './tournamentMessages';

const getEnumNumericValues = (enumObject: Record<string, unknown>): number[] =>
  Object.values(enumObject).filter(
    (value): value is number => typeof value === 'number'
  );

const createBitwiseEnumSchema = (enumObject: Record<string, unknown>) => {
  const flags = getEnumNumericValues(enumObject);
  const allFlags = flags.reduce((acc, flag) => acc | flag, 0);

  return z
    .number()
    .int()
    .nonnegative()
    .refine((value) => (value & ~allFlags) === 0, {
      message: 'Invalid flag combination',
    });
};

/** A missing value reads "… is required" instead of zod's default message. */
const requiredMessage =
  (message: string) =>
  (issue: { input?: unknown }): string | undefined =>
    issue.input === undefined ? message : undefined;

const hasUniqueValues = (values: readonly number[]) =>
  new Set(values).size === values.length;

const FORUM_URL_PATTERN =
  /^(https:\/\/osu\.ppy\.sh\/(community\/forums\/topics\/\d+|wiki\/en\/Tournaments\/[^?#]*))(\?.*)?$/;

// An empty field reports only that it is required, not also the source rule
const forumUrlSchema = z
  .string()
  .trim()
  .min(1, { error: FORUM_POST_URL_REQUIRED_MESSAGE, abort: true })
  .regex(FORUM_URL_PATTERN, FORUM_POST_URL_SOURCE_MESSAGE)
  .transform((value) => value.split('?')[0]);

export const MAX_SUBMISSION_IDS = 1000;
export const MAX_1V1_TEAM_SIZE = 3;

const matchIdSchema = z.number().int().positive();
const beatmapIdSchema = z.number().int().positive().max(20_000_000);

const MAX_MATCH_IDS_MESSAGE = maxMatchIdsMessage(MAX_SUBMISSION_IDS);
const MAX_BEATMAP_IDS_MESSAGE = maxBeatmapIdsMessage(MAX_SUBMISSION_IDS);

// Validate these together so an error in another field cannot hide the team size error.
const submissionSizes = z
  .object({
    lobbySize: z
      .number({ error: requiredMessage(LOBBY_SIZE_REQUIRED_MESSAGE) })
      .int()
      .min(1, LOBBY_SIZE_MINIMUM_MESSAGE)
      .max(8, LOBBY_SIZE_MAXIMUM_MESSAGE),
    maxRosterSize: z
      .number({ error: TEAM_SIZE_WHOLE_NUMBER_MESSAGE })
      .int(TEAM_SIZE_WHOLE_NUMBER_MESSAGE)
      .min(1, TEAM_SIZE_MINIMUM_MESSAGE)
      .optional(),
  })
  .superRefine(({ lobbySize, maxRosterSize }, ctx) => {
    if (lobbySize !== 1) return;

    if (maxRosterSize === undefined || maxRosterSize > MAX_1V1_TEAM_SIZE) {
      ctx.addIssue({
        code: 'custom',
        path: ['maxRosterSize'],
        message:
          maxRosterSize === undefined
            ? TEAM_SIZE_REQUIRED_MESSAGE
            : maxTeamSizeMessage(MAX_1V1_TEAM_SIZE),
      });
    }
  });

const baseSubmissionSchema = z.object({
  name: z.string().min(1, TOURNAMENT_NAME_REQUIRED_MESSAGE),
  abbreviation: z.string().min(1, TOURNAMENT_ABBREVIATION_REQUIRED_MESSAGE),
  forumUrl: forumUrlSchema,
  ruleset: z.enum(Ruleset, {
    error: requiredMessage(RULESET_REQUIRED_MESSAGE),
  }),
  rankRangeLowerBound: z
    .number({
      error: (issue) =>
        issue.input === undefined
          ? RANK_RESTRICTION_REQUIRED_MESSAGE
          : RANK_RESTRICTION_WHOLE_NUMBER_MESSAGE,
    })
    .int(RANK_RESTRICTION_WHOLE_NUMBER_MESSAGE)
    .min(1, RANK_RESTRICTION_MINIMUM_MESSAGE),
  rejectionReason: createBitwiseEnumSchema(TournamentRejectionReason).default(
    TournamentRejectionReason.None
  ),
  isLazer: z.boolean().default(false),
  ids: z
    .array(matchIdSchema)
    .min(1, 'At least one match ID is required')
    .max(MAX_SUBMISSION_IDS, MAX_MATCH_IDS_MESSAGE),
  beatmapIds: z
    .array(beatmapIdSchema)
    .max(MAX_SUBMISSION_IDS, MAX_BEATMAP_IDS_MESSAGE)
    .default([]),
});

export const TournamentSubmissionInputSchema = baseSubmissionSchema
  .check((ctx) => {
    const {
      value: { ids, beatmapIds },
      issues,
    } = ctx;

    if (!hasUniqueValues(ids)) {
      issues.push({
        path: ['ids'],
        code: 'custom',
        message: 'Duplicate match IDs are not allowed',
        input: ids,
      });
    }

    if (!hasUniqueValues(beatmapIds)) {
      issues.push({
        path: ['beatmapIds'],
        code: 'custom',
        message: 'Duplicate beatmap IDs are not allowed',
        input: beatmapIds,
      });
    }
  })
  .and(submissionSizes);

export type TournamentSubmissionInput = z.infer<
  typeof TournamentSubmissionInputSchema
>;

// Bare IDs use the tournament's client. Keep the client from each URL
// until we can check it against the tournament selection.
const matchLink = z.union([z.string(), z.number()]).transform((value, ctx) => {
  const match = String(value)
    .trim()
    .match(
      /^(?:(\d+)|https:\/\/osu\.ppy\.sh\/(community\/matches|mp|multiplayer\/rooms)\/(\d+)(?:\/events)?)$/
    );
  const id = Number(match?.[1] ?? match?.[3]);
  if (!match || !Number.isSafeInteger(id) || id <= 0) {
    ctx.addIssue({
      code: 'custom',
      message: 'All match links must be valid osu! match IDs or URLs',
    });
    return z.NEVER;
  }
  return {
    id,
    isLazer: match[2] ? match[2] === 'multiplayer/rooms' : undefined,
  };
});

const parseBeatmapIds = z.preprocess(
  (val) => {
    if (
      !val ||
      (Array.isArray(val) && val.length === 0) ||
      (typeof val === 'string' && val.trim() === '')
    ) {
      return [];
    }

    if (Array.isArray(val)) {
      return val.map((item) => {
        if (!item || (typeof item === 'string' && item.trim() === '')) {
          return 0;
        }

        const str = String(item).trim();
        const match = str.match(
          /^(?:(\d+)|https:\/\/osu\.ppy\.sh\/b\/(\d+)|https:\/\/osu\.ppy\.sh\/beatmapsets\/\d+#(?:osu|fruits|mania|taiko)\/(\d+))$/
        );
        const numericId = match ? Number(match[1] || match[2] || match[3]) : 0;
        return numericId > 20_000_000 ? 0 : numericId;
      });
    }

    return [];
  },
  z
    .array(beatmapIdSchema)
    .max(MAX_SUBMISSION_IDS, MAX_BEATMAP_IDS_MESSAGE)
    .refine(
      (val) => val.every((id) => id > 0),
      'All beatmap links must be valid osu! beatmap IDs or URLs'
    )
);

// Check the links and the checkbox together even if another field is missing.
const submissionMatches = baseSubmissionSchema
  .pick({ isLazer: true })
  .extend({
    ids: z
      .array(matchLink)
      .min(1, 'At least one valid match link is required')
      .max(MAX_SUBMISSION_IDS, MAX_MATCH_IDS_MESSAGE),
  })
  .transform(({ ids: links, isLazer }, ctx) => {
    const clients = new Set(links.map((link) => link.isLazer));
    if (clients.has(!isLazer)) {
      ctx.addIssue({
        path: ['ids'],
        code: 'custom',
        message: matchClientMessage(isLazer, clients.has(isLazer)),
      });
    }
    return { isLazer, ids: links.map((link) => link.id) };
  });

export const tournamentSubmissionFormSchema = baseSubmissionSchema
  .omit({ ids: true, isLazer: true })
  .extend({ beatmapIds: parseBeatmapIds })
  .and(submissionMatches)
  .check((ctx) => {
    const { ids, beatmapIds } = ctx.value;

    if (!hasUniqueValues(ids)) {
      ctx.issues.push({
        path: ['ids'],
        code: 'custom',
        message: 'Duplicate match IDs are not allowed',
        input: ids,
      });
    }

    if (!hasUniqueValues(beatmapIds)) {
      ctx.issues.push({
        path: ['beatmapIds'],
        code: 'custom',
        message: 'Duplicate beatmap IDs are not allowed',
        input: beatmapIds,
      });
    }
  })
  .and(submissionSizes);

export type TournamentSubmissionFormValues = z.infer<
  typeof tournamentSubmissionFormSchema
>;

export const TournamentSubmissionResponseSchema = z.object({
  id: z.number().int().positive(),
  warnings: z.array(z.string().min(1)).optional(),
});

export type TournamentSubmissionResponse = z.infer<
  typeof TournamentSubmissionResponseSchema
>;
