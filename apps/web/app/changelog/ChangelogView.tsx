'use client';

import useSWR from 'swr';

import { DateText } from '@/components/kit/format/DateText';
import { HeroTabs } from '@/components/kit/layout/HeroTabs';
import { Panel } from '@/components/kit/layout/Panel';
import { EntityLink } from '@/components/kit/tables/EntityLink';
import { tokenizeChangelogText } from '@/lib/changelog/parse';
import { orpc } from '@/lib/orpc/orpc';
import {
  CHANGELOG_AREAS,
  type ChangelogArea,
  type ChangelogDay,
  type ChangelogItem,
} from '@/lib/orpc/schema/changelog';

import { CHANGELOG_TAB_LABELS, changelogTabsClassName } from './ChangelogFrame';

/** How often an open page asks for new releases. */
const REFRESH_MS = 60_000;

/** Every change on one tab, by day. New releases show without a reload. */
export function ChangelogView({
  tab,
  initialDays,
}: {
  tab: ChangelogArea;
  initialDays: ChangelogDay[];
}) {
  const { data: days } = useSWR('changelog', () => orpc.changelog.list(), {
    fallbackData: initialDays,
    refreshInterval: REFRESH_MS,
  });

  return (
    <Panel>
      <HeroTabs
        aria-label="Changelog"
        value={tab}
        className={changelogTabsClassName}
        items={CHANGELOG_AREAS.map((area) => ({
          value: area,
          label: CHANGELOG_TAB_LABELS[area],
          href: `/changelog?tab=${area}`,
          testId: `tab-${area}`,
        }))}
      />
      <div className="flex flex-col gap-6 p-4">
        {days
          .filter((day) => day[tab].length > 0)
          .map((day) => (
            <section key={day.date} aria-labelledby={`day-${day.date}`}>
              <h2 id={`day-${day.date}`} className="text-base font-semibold">
                <DateText date={day.date} />
              </h2>
              <ChangelogList items={day[tab]} />
            </section>
          ))}
      </div>
    </Panel>
  );
}

function ChangelogList({ items }: { items: ChangelogItem[] }) {
  return (
    <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-sm leading-6 marker:text-muted-foreground">
      {items.map((item, index) => (
        <li key={index} className="[overflow-wrap:anywhere]">
          <ChangelogText text={item.text} />
          {item.items.length > 0 ? <ChangelogList items={item.items} /> : null}
        </li>
      ))}
    </ul>
  );
}

function ChangelogText({ text }: { text: string }) {
  return tokenizeChangelogText(text).map((token, index) => {
    switch (token.kind) {
      case 'text':
        return token.text;
      case 'code':
        return (
          <code key={index} className="font-sans font-medium">
            {token.text}
          </code>
        );
      case 'link':
        return token.external ? (
          <EntityLink
            key={index}
            variant="inline"
            href={token.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {token.text}
            <span className="sr-only"> (opens in a new tab)</span>
          </EntityLink>
        ) : (
          <EntityLink key={index} variant="inline" href={token.href}>
            {token.text}
          </EntityLink>
        );
    }
  });
}
