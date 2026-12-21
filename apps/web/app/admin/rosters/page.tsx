import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import { Users } from 'lucide-react';
import { auth } from '@/lib/auth/auth';
import { hasAdminScope } from '@/lib/auth/roles';
import { PageFrame } from '@/components/kit/layout/PageFrame';
import { PageHeader } from '@/components/kit/layout/PageHeader';
import { RowListSkeleton } from '@/components/kit/feedback/Skeletons';
import RosterQueue from './RosterQueue';

export const metadata = { title: 'Roster issues' };
export default async function Page() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session || !hasAdminScope(session.dbUser?.scopes ?? []))
    redirect('/unauthorized');
  return (
    <PageFrame>
      <PageHeader
        icon={Users}
        title="Roster issues"
        description="Confirm opponents or assign players to teams without changing match verification."
      />
      <Suspense fallback={<RowListSkeleton rows={5} />}>
        <RosterQueue />
      </Suspense>
    </PageFrame>
  );
}
