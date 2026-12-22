'use client';

import { Swords, TriangleAlert } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import type { RosterSides } from '@otr/core/osu/roster';
import {
  DataTable,
  DataTableBody,
  DataTableCell,
  DataTableHead,
  DataTableHeader,
  DataTableRow,
} from '@/components/kit/tables/DataTable';
import { PhoneRow, PhoneRowList } from '@/components/kit/tables/PhoneRow';
import { formatCountOf } from '@/lib/kit/format/number';
import { cn } from '@/lib/utils';
import type { NameOf } from './RosterTeams';

type Game = { id: number; scores: { playerId: number }[] };

export type ConflictRow = {
  key: number;
  players: string[];
  /** Why the row is wrong: "Both on Team 2". */
  reason: string | null;
  link: ReactNode;
};

/** "A vs B". A line never breaks inside a name, even one with a hyphen. */
function Versus({ names }: { names: string[] }) {
  return names.map((name, i) => (
    <Fragment key={i}>
      {i > 0 && ' vs '}
      <span className="inline-block max-w-full">{name}</span>
    </Fragment>
  ));
}

/** Each conflict on its own line of the callout, in columns to compare. */
export function ConflictRows({
  label,
  rows,
}: {
  label: string;
  rows: ConflictRow[];
}) {
  return (
    <ul
      aria-label={label}
      className="divide-y divide-callout-danger-border/60 border-t border-callout-danger-border/60"
    >
      {rows.map((row) => (
        <li
          key={row.key}
          className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2.5 gap-y-0.5 py-2 sm:grid-cols-[1rem_minmax(0,1fr)_7rem_7rem]"
        >
          <Swords aria-hidden className="mt-0.5 size-4" />
          <span className="font-medium break-words text-foreground">
            <Versus names={row.players} />
          </span>
          <span className="col-start-2 sm:col-start-3">{row.reason}</span>
          <span className="col-start-2 sm:col-start-4 sm:text-right">
            {row.link}
          </span>
        </li>
      ))}
    </ul>
  );
}

const ConflictIcon = () => (
  <TriangleAlert
    aria-label="Conflict"
    className="mt-0.5 size-4 shrink-0 text-callout-danger-foreground"
  />
);

/** Says what is wrong with a game, or null when no team explains it. */
export function conflictReason(game: Game, sides: RosterSides) {
  const ids = game.scores.map((s) => s.playerId);
  if (ids.length !== 2) return formatCountOf(ids.length, 'player');
  const team = sides.findIndex((side) => ids.every((id) => side.includes(id)));
  return team < 0 ? null : `Both on Team ${team + 1}`;
}

/**
 * One row per game with each player under their own team. A game with a
 * player on no known team lists its players across both columns.
 */
export function GameTable({
  games,
  sides,
  conflicts,
  name,
  gameLink,
}: {
  games: Game[];
  /** Null when the players need no teams, as in a duel. */
  sides: RosterSides | null;
  conflicts: ReadonlySet<number>;
  name: NameOf;
  gameLink: (gameId: number) => ReactNode;
}) {
  const teams = sides?.[0].length ? sides : null;
  // Team 1's player first, as in the table's columns.
  const byTeam = (ids: number[]) =>
    teams
      ? [
          ...ids.filter((id) => teams[0].includes(id)),
          ...ids.filter((id) => !teams[0].includes(id)),
        ]
      : ids;
  const phoneRows = (
    <PhoneRowList aria-label="Games">
      {games.map((game) => {
        const ids = game.scores.map((s) => s.playerId);
        const wrong = conflicts.has(game.id);
        const reason = wrong && conflictReason(game, teams ?? [[], []]);
        return (
          <PhoneRow
            key={game.id}
            className={cn(wrong && 'bg-callout-danger')}
            title={
              <span className="min-w-0 break-words whitespace-normal">
                <Versus names={byTeam(ids).map(name)} />
              </span>
            }
            description={
              <>
                {gameLink(game.id)}
                {reason && <span className="ml-2">{reason}</span>}
              </>
            }
            value={wrong ? <ConflictIcon /> : undefined}
          />
        );
      })}
    </PhoneRowList>
  );
  return (
    <div className="mt-2 overflow-hidden rounded-lg border">
      <DataTable fixed aria-label="Games" phoneRows={phoneRows}>
        <DataTableHeader>
          <DataTableRow>
            <DataTableHead className="w-44">Game</DataTableHead>
            {teams ? (
              <>
                <DataTableHead>Team 1</DataTableHead>
                <DataTableHead>Team 2</DataTableHead>
              </>
            ) : (
              <DataTableHead>Players</DataTableHead>
            )}
          </DataTableRow>
        </DataTableHeader>
        <DataTableBody>
          {games.map((game) => {
            const ids = game.scores.map((s) => s.playerId);
            const columns =
              teams && ids.every((id) => teams.flat().includes(id))
                ? teams.map((team) => ids.filter((id) => team.includes(id)))
                : null;
            const wrong = conflicts.has(game.id);
            return (
              <DataTableRow
                key={game.id}
                className={cn(wrong && 'bg-callout-danger')}
              >
                <DataTableCell className="align-top whitespace-normal">
                  <span className="flex items-start gap-1.5">
                    {gameLink(game.id)}
                    {wrong && <ConflictIcon />}
                  </span>
                </DataTableCell>
                {columns ? (
                  columns.map((team, i) => (
                    <DataTableCell
                      key={i}
                      className="align-top break-words whitespace-normal"
                    >
                      {team.length > 0 &&
                        team.map((id) => <div key={id}>{name(id)}</div>)}
                    </DataTableCell>
                  ))
                ) : (
                  <DataTableCell
                    colSpan={teams ? 2 : 1}
                    className="align-top break-words whitespace-normal"
                  >
                    <Versus names={ids.map(name)} />
                  </DataTableCell>
                )}
              </DataTableRow>
            );
          })}
        </DataTableBody>
      </DataTable>
    </div>
  );
}
