'use client';

import RouteError from '@/components/error/RouteError';
import { PageFrame } from '@/components/kit/layout/PageFrame';

export default function ChangelogError({ retry }: { retry: () => void }) {
  return (
    <PageFrame>
      <RouteError title="The changelog could not load" retry={retry} />
    </PageFrame>
  );
}
