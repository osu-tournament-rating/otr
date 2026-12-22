'use client';

import { CircleHelp, TriangleAlert, Trophy } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import type { RosterSides } from '@otr/core/osu/roster';
import { Badge } from '@/components/kit/status/Badge';
import { Tile } from '@/components/kit/layout/Tile';
import { EntityLink } from '@/components/kit/tables/EntityLink';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { formatCount } from '@/lib/kit/format/number';
import { cn } from '@/lib/utils';

export type NameOf = (playerId: number) => string;

/** `0` puts the group's first side on Team 1, `1` puts it on Team 2. */
export type Orientation = 0 | 1;

/** Players who faced only each other, so either side could be on Team 1. */
export type RosterGroup = {
  sides: RosterSides;
  orientation: Orientation | null;
  gameIds: number[];
  /** The placement before any edit, and where it came from. */
  initial?: { orientation: Orientation; label: string };
};

const and = new Intl.ListFormat('en-US');
const or = new Intl.ListFormat('en-US', { type: 'disjunction' });

/**
 * Both teams side by side, with the score once every player has a team. A
 * player in a conflict is red. A group without a team leaves an amber slot
 * on both sides.
 */
export function TeamCards({
  sides,
  solo = false,
  name,
  score,
  flagged,
  oversized,
  open = [],
}: {
  sides: RosterSides;
  /** One player a side: the card is named after the player. */
  solo?: boolean;
  name: NameOf;
  score?: { first: number; second: number } | null;
  flagged?: ReadonlySet<number>;
  /** Whether each team is over the roster limit. */
  oversized?: readonly boolean[];
  /** Groups that still need a team. */
  open?: readonly RosterGroup[];
}) {
  const wins = score ? [score.first, score.second] : null;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {sides.map((team, i) => (
        <Tile
          key={i}
          role="group"
          aria-label={solo ? name(team[0]!) : `Team ${i + 1}`}
          className={cn(
            'min-w-0',
            oversized?.[i] && 'border-callout-danger-border'
          )}
        >
          <div className="flex items-start justify-between gap-2">
            <h3 className="min-w-0 text-sm leading-7 font-semibold break-words">
              {solo ? (
                <EntityLink href={`/players/${team[0]}`} wrap>
                  {name(team[0]!)}
                </EntityLink>
              ) : (
                `Team ${i + 1}`
              )}
            </h3>
            {wins && (
              <span
                aria-hidden
                className="flex shrink-0 items-center gap-1.5 text-lg font-semibold tabular-nums"
              >
                {wins[i]! > wins[1 - i]! && (
                  <Trophy className="size-4 text-muted-foreground" />
                )}
                {formatCount(wins[i]!)}
              </span>
            )}
          </div>
          {!solo && (
            <ul className="mt-1 space-y-1 text-sm">
              {team.map((id) => {
                const wrong = flagged?.has(id);
                return (
                  <li
                    key={id}
                    className={cn(
                      'flex items-start gap-2 rounded-md py-1 break-words',
                      wrong && 'bg-callout-danger px-2'
                    )}
                  >
                    {wrong && (
                      <TriangleAlert
                        aria-label="In a conflict"
                        className="mt-0.5 size-4 shrink-0 text-callout-danger-foreground"
                      />
                    )}
                    <EntityLink href={`/players/${id}`} wrap>
                      {name(id)}
                    </EntityLink>
                  </li>
                );
              })}
              {open.map(({ sides: [a, b] }) => (
                <li
                  key={a[0]}
                  className="flex items-start gap-2 rounded-md border border-dashed border-callout-warning-border bg-callout-warning px-2 py-1 text-callout-warning-foreground"
                >
                  <CircleHelp aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0 break-words">
                    {or.format(
                      [a, b].map((side) => and.format(side.map(name)))
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Tile>
      ))}
    </div>
  );
}

/** Asks which side of a group joins Team 1. The other side joins Team 2. */
export function TeammateChoice({
  group: { sides, orientation, gameIds, initial },
  question,
  name,
  gameLink,
  disabled,
  onChoose,
}: {
  group: RosterGroup;
  question: string;
  name: NameOf;
  gameLink: (gameId: number) => ReactNode;
  disabled: boolean;
  onChoose: (orientation: Orientation) => void;
}) {
  const id = useId();
  return (
    <div className="space-y-2">
      <p id={id} className="break-words">
        {and.format(sides.flat().map(name))} played only each other, in{' '}
        {gameIds.length === 1
          ? gameLink(gameIds[0]!)
          : `${formatCount(gameIds.length)} games`}
        .
      </p>
      <RadioGroup
        aria-label={question}
        aria-describedby={id}
        disabled={disabled}
        value={orientation?.toString() ?? ''}
        onValueChange={(value) => onChoose(value === '0' ? 0 : 1)}
        className="gap-2 sm:grid-cols-2"
      >
        {([0, 1] as const).map((option) => (
          <label
            key={option}
            htmlFor={`${id}-${option}`}
            className={cn(
              'flex cursor-pointer items-center gap-2.5 rounded-lg border bg-background px-3 py-2 font-medium text-foreground transition-colors hover:border-ring/40',
              orientation === option && 'border-primary hover:border-primary'
            )}
          >
            <RadioGroupItem id={`${id}-${option}`} value={option.toString()} />
            <span className="min-w-0 flex-1 break-words">
              {and.format(sides[option].map(name))}
            </span>
            {initial?.orientation === option && (
              <Badge size="sm" variant="outline">
                {initial.label}
              </Badge>
            )}
          </label>
        ))}
      </RadioGroup>
    </div>
  );
}
