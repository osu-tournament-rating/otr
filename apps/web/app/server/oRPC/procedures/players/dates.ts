import { gte, lte, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

export interface PlayerHistoryFilters {
  ruleset?: number;
  dateMin?: string;
  dateMax?: string;
}

export interface DateBounds {
  start: string | null;
  end: string | null;
}

const parseDateInput = (value?: string): Date | null => {
  if (!value) {
    return null;
  }

  const parsed = new Date(value);

  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed;
};

export const resolveDateBounds = (
  dateMin?: string,
  dateMax?: string
): DateBounds => {
  const minDate = parseDateInput(dateMin);
  const maxDate = parseDateInput(dateMax);

  if (minDate) {
    minDate.setUTCHours(0, 0, 0, 0);
  }

  if (maxDate) {
    maxDate.setUTCHours(23, 59, 59, 999);
  }

  return {
    start: minDate ? minDate.toISOString() : null,
    end: maxDate ? maxDate.toISOString() : null,
  };
};

// Apply inclusive UTC days to the timestamp that owns each statistic.
export function dateFilters(column: AnyPgColumn, bounds: DateBounds) {
  const filters: SQL[] = [];
  if (bounds.start) filters.push(gte(column, bounds.start));
  if (bounds.end) filters.push(lte(column, bounds.end));
  return filters;
}
