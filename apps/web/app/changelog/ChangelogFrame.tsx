import { ScrollText } from 'lucide-react';
import type * as React from 'react';

import { PageFrame } from '@/components/kit/layout/PageFrame';
import { PageHeader } from '@/components/kit/layout/PageHeader';
import type { ChangelogArea } from '@/lib/orpc/schema/changelog';

export const CHANGELOG_TAB_LABELS: Record<ChangelogArea, string> = {
  website: 'Website',
  api: 'API',
  processor: 'Processor',
};

/** Keeps the tabs under the site header while the page scrolls. */
export const changelogTabsClassName =
  'sticky top-(--header-height-px) z-10 border-b bg-muted';

/** The changelog's frame and header, shared with its loading screen. */
export function ChangelogFrame(props: React.ComponentProps<typeof PageFrame>) {
  const { children, ...rest } = props;
  return (
    <PageFrame {...rest}>
      <PageHeader icon={ScrollText} title="Changelog" />
      {children}
    </PageFrame>
  );
}
