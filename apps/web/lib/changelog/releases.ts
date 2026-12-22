import { z } from 'zod';

import {
  buildChangelog,
  type Release,
  releaseDate,
} from '@/lib/changelog/parse';
import type { ChangelogDay } from '@/lib/orpc/schema/changelog';

const RELEASES_URL =
  'https://api.github.com/repos/osu-tournament-rating/otr/releases';
const PAGE_SIZE = 100;

/**
 * The first release with a written changelog. Earlier notes are lists of pull
 * request titles that GitHub generated.
 */
const FIRST_DATE = '2026-08-16';

/**
 * How often GitHub is asked for new releases, at most. Without a token it
 * allows 60 requests an hour per address, and this makes at most 30.
 */
export const RELEASES_REFRESH_MS = 2 * 60 * 1000;

/** GitHub takes 3 to 7 seconds to list 100 releases, and longer under load. */
const REQUEST_TIMEOUT_MS = 15_000;

const ReleasePageSchema = z.array(
  z.object({ tag_name: z.string(), body: z.string().nullish() })
);

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Reads the changelog from GitHub releases and keeps it in memory. A call
 * after RELEASES_REFRESH_MS asks GitHub again first. When GitHub can't
 * answer, the last changelog stays, and only a server that never got one
 * throws.
 */
export function createChangelogSource({
  fetch: request,
  now = Date.now,
  onError,
}: {
  fetch: Fetch;
  now?: () => number;
  onError: (error: unknown) => void;
}): () => Promise<ChangelogDay[]> {
  let releases: Release[] = [];
  let changelog: ChangelogDay[] | null = null;
  let etag: string | null = null;
  let checkedAt = -Infinity;
  let checking: Promise<void> | null = null;

  async function getPage(page: number, knownEtag: string | null) {
    const response = await request(
      `${RELEASES_URL}?per_page=${PAGE_SIZE}&page=${page}`,
      {
        headers: {
          accept: 'application/vnd.github+json',
          'user-agent': 'otr-web',
          'x-github-api-version': '2022-11-28',
          ...(knownEtag && { 'if-none-match': knownEtag }),
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }
    );
    if (response.status === 304) return null;
    if (!response.ok) {
      throw new Error(`GitHub releases returned ${response.status}`);
    }

    const all = ReleasePageSchema.parse(await response.json());
    const kept = all
      .map(({ tag_name, body }) => ({ tag: tag_name, body: body ?? '' }))
      .filter(({ tag }) => (releaseDate(tag) ?? '') >= FIRST_DATE);
    return {
      releases: kept,
      // A page that is short or reaches past FIRST_DATE is the last to read.
      last: all.length < PAGE_SIZE || kept.length < all.length,
      etag: response.headers.get('etag'),
    };
  }

  async function check() {
    const first = await getPage(1, etag);
    if (!first) return;

    let next = first.releases;
    if (releases.length > 0) {
      // Older pages were read before, so keep what the first page is too short
      // to list. The first page replaces the rest, edits and deletions included.
      const oldestDate = next.map(({ tag }) => releaseDate(tag)!).sort()[0];
      const tags = new Set(next.map(({ tag }) => tag));
      const older = first.last
        ? []
        : releases.filter(
            ({ tag }) => !tags.has(tag) && releaseDate(tag)! <= oldestDate
          );
      next = [...next, ...older];
    } else {
      let last = first.last;
      for (let page = 2; !last; page++) {
        const older = await getPage(page, null);
        next = [...next, ...(older?.releases ?? [])];
        last = older?.last ?? true;
      }
    }

    releases = next;
    changelog = buildChangelog(next);
    etag = first.etag;
  }

  return async () => {
    if (now() - checkedAt >= RELEASES_REFRESH_MS) {
      checking ??= check()
        .catch(onError)
        .finally(() => {
          checkedAt = now();
          checking = null;
        });
    }
    if (checking) await checking;

    if (!changelog) {
      throw new Error('The changelog has not loaded from GitHub');
    }
    return changelog;
  };
}
