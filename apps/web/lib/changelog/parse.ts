import {
  CHANGELOG_AREAS,
  type ChangelogArea,
  type ChangelogDay,
  type ChangelogItem,
} from '@/lib/orpc/schema/changelog';

/** The parts of a GitHub release the changelog reads. */
export interface Release {
  tag: string;
  body: string;
}

/** `YYYY.MM.DD`, plus `.N` for a day's later releases. */
const RELEASE_TAG = /^(\d{4})\.(\d{2})\.(\d{2})(?:\.(\d+))?$/;

/** The day a release tag names as `YYYY-MM-DD`, or null for any other tag. */
export function releaseDate(tag: string): string | null {
  const match = RELEASE_TAG.exec(tag);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

/** Which of its day's releases this was: 0 for the first, then 1, 2, 3. */
function releaseNumber(tag: string): number {
  return Number(RELEASE_TAG.exec(tag)?.[4] ?? 0);
}

/** Sorts newest first. `.10` comes after `.9`, which GitHub's own order breaks. */
function compareReleases(a: Release, b: Release): number {
  const [dateA, dateB] = [releaseDate(a.tag) ?? '', releaseDate(b.tag) ?? ''];
  return (
    dateB.localeCompare(dateA) || releaseNumber(b.tag) - releaseNumber(a.tag)
  );
}

const API = /`(?:GET|POST|PUT|PATCH|DELETE) \/|(?<!osu! )\bAPI\b/;
const PROCESSOR = /\bprocessor\b|\breplay\b|\bstarting ratings?\b/i;

/** A link to anything but the API reference, or a mention of the site. */
const ALSO_WEBSITE =
  /\]\((?!https:\/\/otr\.stagec\.net\/spec\b)[^)]*\)|\bsite\b/;

/**
 * The tabs a bullet belongs on, read from its wording, since releases don't
 * say which app a change was in. The pull-request skill tells authors which
 * words to use. Link addresses don't count as words.
 */
export function changelogAreas(text: string): ChangelogArea[] {
  const words = text.replace(/\]\([^)]*\)/g, ']');
  if (PROCESSOR.test(words)) return ['processor'];
  if (!API.test(words)) return ['website'];
  return ALSO_WEBSITE.test(text) ? ['website', 'api'] : ['api'];
}

const BULLET = /^(\s*)[-*]\s+(\S.*)$/;
const CHANGELOG_HEADING = /^##\s+changelog\s*$/i;
const NONE = /^none\.?$/i;
/** Text that ends with its own punctuation, quoted or not. */
const PUNCTUATED = /[.:!?]["'”’)]?$/;

type AreaItems = Record<ChangelogArea, ChangelogItem[]>;

/**
 * Reads a release's bullets into the tabs they belong on. A website bullet
 * with API or processor details under it shows on both tabs, each with its
 * own details.
 */
export function parseReleaseBody(body: string): AreaItems {
  const lines = body.split(/\r?\n/);
  const result: AreaItems = { website: [], api: [], processor: [] };

  const top: { item: ChangelogItem; areas: ChangelogArea[] }[] = [];
  let parents: { indent: number; item: ChangelogItem }[] = [];
  let apiSection = false;

  // Releases before October 2026 have no changelog heading, only bullets.
  const start = lines.findIndex((line) => CHANGELOG_HEADING.test(line)) + 1;
  for (const line of lines.slice(start)) {
    if (line.startsWith('#')) {
      apiSection = /\bAPI\b/.test(line);
      continue;
    }

    const bullet = BULLET.exec(line);
    if (!bullet || NONE.test(bullet[2])) continue;

    const indent = bullet[1].length;
    // Bullets end with a period, but some authors left it out.
    const text = bullet[2].trim();
    const item: ChangelogItem = {
      text: PUNCTUATED.test(text) ? text : `${text}.`,
      items: [],
    };
    parents = parents.filter((parent) => parent.indent < indent);

    const parent = parents.at(-1);
    if (parent) {
      parent.item.items.push(item);
    } else {
      top.push({
        item,
        areas: apiSection ? ['api'] : changelogAreas(item.text),
      });
    }
    parents.push({ indent, item });
  }

  for (const { item, areas } of top) {
    if (!areas.includes('website')) {
      for (const area of areas) result[area].push(item);
      continue;
    }

    const details: AreaItems = { website: [], api: [], processor: [] };
    for (const detail of item.items) {
      for (const area of changelogAreas(detail.text)) {
        details[area].push(detail);
      }
    }
    result.website.push({ text: item.text, items: details.website });
    for (const other of ['api', 'processor'] as const) {
      if (areas.includes(other)) {
        result[other].push(item);
      } else if (details[other].length > 0) {
        result[other].push({ text: item.text, items: details[other] });
      }
    }
  }

  return result;
}

/** Groups releases by day, newest first, without the days that changed nothing. */
export function buildChangelog(releases: Release[]): ChangelogDay[] {
  const days = new Map<string, ChangelogDay>();

  for (const release of [...releases].sort(compareReleases)) {
    const date = releaseDate(release.tag);
    if (!date) continue;

    const day = days.get(date) ?? { date, website: [], api: [], processor: [] };
    days.set(date, day);

    const parsed = parseReleaseBody(release.body);
    for (const area of CHANGELOG_AREAS) {
      // Two releases can carry the same pull request.
      const seen = new Set(day[area].map(({ text }) => text));
      day[area].push(...parsed[area].filter(({ text }) => !seen.has(text)));
    }
  }

  return [...days.values()].filter(
    (day) => day.website.length + day.api.length + day.processor.length > 0
  );
}

export type ChangelogToken =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'link'; text: string; href: string; external: boolean };

const TOKEN = /\[([^\]]+)\]\((https:\/\/[^\s)]+)\)|`([^`]+)`/g;
const SITE_ORIGIN = 'https://otr.stagec.net';

/**
 * Splits a bullet into plain text, code and links. A link to the site becomes
 * a path, so it stays on the site being viewed.
 */
export function tokenizeChangelogText(text: string): ChangelogToken[] {
  const tokens: ChangelogToken[] = [];
  let end = 0;

  for (const match of text.matchAll(TOKEN)) {
    // A malformed address stays as the text its author typed.
    if (match[2] !== undefined && !URL.canParse(match[2])) continue;

    if (match.index > end) {
      tokens.push({ kind: 'text', text: text.slice(end, match.index) });
    }
    end = match.index + match[0].length;

    if (match[3] !== undefined) {
      tokens.push({ kind: 'code', text: match[3] });
      continue;
    }

    const url = new URL(match[2]);
    const external = url.origin !== SITE_ORIGIN;
    tokens.push({
      kind: 'link',
      text: match[1].replaceAll('`', ''),
      href: external ? url.href : `${url.pathname}${url.search}${url.hash}`,
      external,
    });
  }

  if (end < text.length) {
    tokens.push({ kind: 'text', text: text.slice(end) });
  }
  return tokens;
}
