import { and, eq, sql } from 'drizzle-orm';

import * as schema from './schema';

type QueryLogger = {
  info?: (message: string, context?: Record<string, unknown>) => void;
  warn?: (message: string, context?: Record<string, unknown>) => void;
};

type QueryDb = {
  select: (...args: any[]) => any;
  update: (...args: any[]) => any;
  query: {
    tournaments: {
      findFirst: (args: any) => Promise<
        | {
            startTime: string | null;
            endTime: string | null;
            modifications?: { field: string }[];
          }
        | null
        | undefined
      >;
    };
  };
};

interface SyncTournamentDateRangeOptions {
  logger?: QueryLogger;
}

const toValidDate = (value: string | null): Date | null => {
  if (!value) {
    return null;
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? null : parsed;
};

export const syncTournamentDateRange = async (
  db: QueryDb,
  tournamentId: number,
  options?: SyncTournamentDateRangeOptions
): Promise<void> => {
  const logger = options?.logger;

  const matchRows: Array<{ startTime: string | null }> = await db
    .select({ startTime: schema.matches.startTime })
    .from(schema.matches)
    .where(eq(schema.matches.tournamentId, tournamentId));

  const sortedDates = matchRows
    .map((row) => toValidDate(row.startTime))
    .filter((value): value is Date => value instanceof Date)
    .sort((a, b) => a.getTime() - b.getTime());

  const tournament = await db.query.tournaments.findFirst({
    where: eq(schema.tournaments.id, tournamentId),
    with: { modifications: { columns: { field: true } } },
    columns: {
      startTime: true,
      endTime: true,
    },
  });

  if (!tournament) {
    logger?.warn?.('Attempted to sync date range for unknown tournament', {
      tournamentId,
    });
    return;
  }

  const protectedFields = new Set(
    tournament.modifications?.map(({ field }) => field)
  );
  const startTime = protectedFields.has('start_time')
    ? tournament.startTime
    : (sortedDates.at(0)?.toISOString() ?? null);
  const endTime = protectedFields.has('end_time')
    ? tournament.endTime
    : (sortedDates.at(-1)?.toISOString() ?? null);
  if (tournament.startTime === startTime && tournament.endTime === endTime)
    return;

  // Keep a concurrent edit made after this snapshot, too.
  await db
    .update(schema.tournaments)
    .set({ startTime, endTime, updated: new Date().toISOString() })
    .where(
      and(
        eq(schema.tournaments.id, tournamentId),
        sql`${schema.tournaments.startTime} IS NOT DISTINCT FROM ${tournament.startTime}::timestamptz`,
        sql`${schema.tournaments.endTime} IS NOT DISTINCT FROM ${tournament.endTime}::timestamptz`
      )
    );
  logger?.info?.('Synchronized tournament dates from matches', {
    tournamentId,
    startTime,
    endTime,
  });
};
