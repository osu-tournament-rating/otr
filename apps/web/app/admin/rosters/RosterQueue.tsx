'use client';
import Link from 'next/link';
import TournamentRosters from './TournamentRosters';
import { Users } from 'lucide-react';
import { useState } from 'react';
import { RosterDialog } from '@/components/matches/RosterDialog';
import { useRosterIssues } from '@/components/matches/useRosterIssues';
import { Button } from '@/components/kit/controls/Button';
import { SectionHeader } from '@/components/kit/layout/SectionHeader';
import { Panel } from '@/components/kit/layout/Panel';
import { RowList, RowListItem } from '@/components/kit/layout/RowList';
import { EmptyState } from '@/components/kit/feedback/EmptyState';
import { RowListSkeleton } from '@/components/kit/feedback/Skeletons';
import { PaginationFooter } from '@/components/kit/tables/PaginationFooter';
import { EntityLink } from '@/components/kit/tables/EntityLink';
import { VerificationStatusBadge } from '@/components/kit/status/VerificationStatusBadge';
import SectionError from '@/components/error/SectionError';
import { formatCountOf } from '@/lib/kit/format/number';
import {
  defineListParams,
  numberParam,
  pageParam,
} from '@/lib/kit/lists/params';
import { useListState } from '@/lib/kit/lists/use-list-state';
import { clampPage } from '@/lib/kit/tables/pagination';

const params = defineListParams({
  page: pageParam(),
  tournamentId: numberParam({
    min: 1,
    max: 2147483647,
    integer: true,
    role: 'scope',
  }),
});
const pageSize = 25;
export default function RosterQueue() {
  const [open, setOpen] = useState<number | null>(null);
  const list = useListState(params, { shallow: true });
  const { tournamentId } = list.state;
  const { data, error, isValidating, mutate } = useRosterIssues(
    true,
    tournamentId ? [tournamentId] : undefined
  );
  const rows = data ?? [];
  const page = clampPage(
    list.state.page,
    Math.max(1, Math.ceil(rows.length / pageSize))
  );
  return (
    <>
      {tournamentId && <TournamentRosters tournamentId={tournamentId} />}
      <Panel>
        <SectionHeader
          title="Unresolved matches"
          infoText={
            tournamentId
              ? undefined
              : 'Open a tournament to check for conflicts before its next statistics update.'
          }
          actions={
            tournamentId ? (
              <Button variant="outline" size="sm" asChild>
                <Link href="/admin/rosters">All tournaments</Link>
              </Button>
            ) : undefined
          }
          icon={Users}
          meta={
            data ? formatCountOf(rows.length, 'match', 'matches') : undefined
          }
        />
        {error ? (
          <SectionError
            title="Could not load roster issues"
            onRetry={() => void mutate()}
            retrying={isValidating}
          />
        ) : !data ? (
          <RowListSkeleton rows={5} />
        ) : !rows.length ? (
          <EmptyState title="No unresolved matches" icon={Users} />
        ) : (
          <>
            <RowList>
              {rows.slice((page - 1) * pageSize, page * pageSize).map((row) => (
                <RowListItem key={row.matchId}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1 basis-52">
                      <EntityLink href={`/matches/${row.matchId}`} wrap>
                        {row.name || `Match #${row.matchId}`}
                      </EntityLink>
                      <div className="mt-1 text-sm text-muted-foreground">
                        <EntityLink
                          href={`/tournaments/${row.tournamentId}?tab=matches`}
                          wrap
                          variant="inline"
                        >
                          {row.tournamentName}
                        </EntityLink>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <VerificationStatusBadge status={row.status} />
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setOpen(row.matchId)}
                        aria-label={`Resolve rosters for ${row.name || row.matchId}`}
                      >
                        Resolve rosters
                      </Button>
                    </div>
                  </div>
                </RowListItem>
              ))}
            </RowList>
            <PaginationFooter
              page={page}
              pageSize={pageSize}
              totalCount={rows.length}
              getPageHref={(p) => list.hrefFor({ page: p })}
              label="Roster issue pages"
            />
          </>
        )}
        {open !== null && (
          <RosterDialog matchId={open} onClose={() => setOpen(null)} />
        )}
      </Panel>
    </>
  );
}
