import { useRouter } from 'next/navigation';
import { useState } from 'react';
import useSWR from 'swr';

import { orpc } from '@/lib/orpc/orpc';

/** How often the page asks again while a job is waiting or running. */
const REFRESH_MS = 5_000;

/** Revalidate this key after queueing a job, so the page follows it. */
export const matchJobsKey = (matchId: number) =>
  ['match-jobs', matchId] as const;

/**
 * Reloads the match page's data once the tournament's queued jobs finish.
 * Results and rosters on the Stats tab come from those jobs, so the refresh
 * right after an admin's edit still shows the old ones. It asks nothing until
 * `matchJobsKey` is revalidated.
 */
export function useMatchJobs(matchId: number, tournamentId?: number) {
  const router = useRouter();
  const [inFlight, setInFlight] = useState(false);
  useSWR(
    tournamentId === undefined ? null : matchJobsKey(matchId),
    () => orpc.tournaments.progress({ id: tournamentId! }),
    {
      refreshInterval: inFlight ? REFRESH_MS : 0,
      revalidateOnMount: false,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      shouldRetryOnError: false,
      onSuccess: (progress) => {
        setInFlight(progress.inFlight);
        // A fast job can finish before the first answer, so refresh then too.
        if (!progress.inFlight) router.refresh();
      },
    }
  );
}
