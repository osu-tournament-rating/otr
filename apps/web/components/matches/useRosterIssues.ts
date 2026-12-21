'use client';
import useSWR from 'swr';
import { orpc } from '@/lib/orpc/orpc';
export function useRosterIssues(enabled: boolean, tournamentIds?: number[]) {
  return useSWR(
    enabled && tournamentIds?.length !== 0
      ? ['rosterIssues', tournamentIds]
      : null,
    () => orpc.admin.listRosterIssues({ tournamentIds }),
    { shouldRetryOnError: false }
  );
}
