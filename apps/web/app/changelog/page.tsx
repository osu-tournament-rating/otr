import type { Metadata } from 'next';

import { parseHeroTab } from '@/lib/kit/layout/hero-tabs';
import { orpc } from '@/lib/orpc/orpc';
import { CHANGELOG_AREAS } from '@/lib/orpc/schema/changelog';

import { ChangelogFrame } from './ChangelogFrame';
import { ChangelogView } from './ChangelogView';

export const metadata: Metadata = {
  title: 'Changelog',
  description: 'Changes to the o!TR website, API and processor',
};

export default async function ChangelogPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const tab = parseHeroTab(
    (await searchParams).tab,
    CHANGELOG_AREAS,
    'website'
  );

  return (
    <ChangelogFrame>
      <ChangelogView tab={tab} initialDays={await orpc.changelog.list()} />
    </ChangelogFrame>
  );
}
