import { z } from 'zod';

/** The changelog's tabs, in order. */
export const CHANGELOG_AREAS = ['website', 'api', 'processor'] as const;

export type ChangelogArea = (typeof CHANGELOG_AREAS)[number];

/** One bullet of the release notes, with the bullets nested under it. */
export interface ChangelogItem {
  /** Markdown: links and inline code only. */
  text: string;
  items: ChangelogItem[];
}

const ChangelogItemSchema: z.ZodType<ChangelogItem> = z.lazy(() =>
  z.object({ text: z.string(), items: z.array(ChangelogItemSchema) })
);

const items = z.array(ChangelogItemSchema);

/** Everything released on one day, newest first. */
export const ChangelogDaySchema = z.object({
  /** `YYYY-MM-DD`, from the release tag. */
  date: z.string(),
  website: items,
  api: items,
  processor: items,
});

export type ChangelogDay = z.infer<typeof ChangelogDaySchema>;

/** Newest day first. Days with no user-facing change are left out. */
export const ChangelogSchema = z.array(ChangelogDaySchema);
