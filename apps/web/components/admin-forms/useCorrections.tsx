'use client';

import { AuditEntityType } from '@otr/core/osu';
import { useState } from 'react';
import useSWR from 'swr';
import { entityTypeToSlug } from '@/lib/audit-entity-types';
import {
  getAuditFieldLabel,
  formatAuditValue,
  formatExcludedPlay,
} from '@/lib/kit/format/audit';
import { orpc } from '@/lib/orpc/orpc';
import type {
  CorrectableObject,
  CorrectionKey,
  RefetchExclusion,
} from '@/lib/orpc/schema/match';
import { ConfirmDialog } from '@/components/kit/controls/ConfirmDialog';
import { InfoButton } from '@/components/kit/layout/InfoButton';
import { Checkbox } from '@/components/ui/checkbox';
import SectionError from '@/components/error/SectionError';

const types = {
  matches: AuditEntityType.Match,
  games: AuditEntityType.Game,
  game_scores: AuditEntityType.Score,
};
export const fieldName = (key: string) =>
  key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** Keep the selected audit ID and source as shown. A stale save must fail
 * rather than clear a newer correction. */
export function useCorrections(
  kind: CorrectableObject,
  id: number,
  open: boolean
) {
  const { data, error, mutate, isValidating } = useSWR(
    open ? ['corrections', kind, id] : null,
    () => orpc.listCorrections({ kind, id }),
    { revalidateOnFocus: false, dedupingInterval: 0 }
  );
  const [choices, setChoices] = useState<CorrectionKey[]>([]);
  const [restorePlays, setRestorePlays] = useState<RefetchExclusion[]>([]);
  const reset = () => {
    setChoices([]);
    setRestorePlays([]);
  };
  const type = types[kind];
  const canRestore = data?.fields.some((item) => item.source !== null);
  const display = (key: string, raw: string) => {
    const { settings, value } = JSON.parse(raw);
    return settings == null
      ? formatAuditValue(type, key, value).text
      : formatAuditValue(type, 'lazerMods', settings).text;
  };
  const controls = error ? (
    <SectionError
      size="inline"
      title="Saved corrections could not load"
      onRetry={() => void mutate()}
      retrying={isValidating}
    />
  ) : data?.fields.length ? (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 flex items-center gap-1.5 text-sm font-medium">
        Protected fields
        <InfoButton label="About protected fields" side="top" align="start">
          {canRestore
            ? 'Select fields to restore from osu! on save and update on future refetches'
            : 'Refetch match data to see the values from osu!'}
        </InfoButton>
      </legend>
      {data.fields.map((item) => {
        const key = fieldName(item.field);
        const auditId = item.auditId ?? item.sourceId;
        return (
          <div
            className="flex flex-wrap items-center gap-2 text-sm"
            key={item.field}
          >
            <label className="flex min-w-0 flex-1 items-center gap-2 [overflow-wrap:anywhere]">
              {item.source && (
                <Checkbox
                  checked={choices.some((c) => c.field === item.field)}
                  onCheckedChange={(checked) =>
                    setChoices((old) =>
                      checked
                        ? [...old, item]
                        : old.filter((c) => c.field !== item.field)
                    )
                  }
                />
              )}
              <span>
                {getAuditFieldLabel(type, key)} · {display(key, item.current)}
                {item.source && (
                  <span className="block text-xs text-muted-foreground">
                    osu! · {display(key, item.source)}
                  </span>
                )}
              </span>
            </label>
            {canRestore && !item.source && (
              <InfoButton
                label={`About the source for ${getAuditFieldLabel(type, key)}`}
                side="top"
              >
                Refetch match data to see the value from osu!
              </InfoButton>
            )}
            <a
              className="text-xs text-link hover:underline"
              href={`/audit/${entityTypeToSlug(type)}/${id}?system=true#audit-${auditId}`}
              target="_blank"
              rel="noreferrer"
            >
              {item.auditId ? 'Edit' : 'Source'} #{auditId}
            </a>
          </div>
        );
      })}
    </fieldset>
  ) : null;
  const excluded = data?.exclusions.length ? (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 flex items-center gap-1.5 text-sm font-medium">
        Excluded plays
        <InfoButton label="About excluded plays" side="top" align="start">
          Select plays to restore on the next refetch, excluding scores deleted
          separately
        </InfoButton>
      </legend>
      {data.exclusions.map((item) => {
        const matches = (c: RefetchExclusion) =>
          c.osuGameId === item.osuGameId && c.playerId === item.playerId;
        return (
          <label
            key={`${item.osuGameId}/${item.playerId}`}
            className="flex items-center gap-2 text-sm"
          >
            <Checkbox
              checked={restorePlays.some(matches)}
              onCheckedChange={(checked) =>
                setRestorePlays((old) =>
                  checked ? [...old, item] : old.filter((c) => !matches(c))
                )
              }
            />
            <span>
              {formatExcludedPlay(item)}
              <span className="block text-xs text-muted-foreground">
                {item.auditId
                  ? `Deletion #${item.auditId}`
                  : 'Missing from historical data'}
              </span>
            </span>
          </label>
        );
      })}
    </fieldset>
  ) : null;
  return {
    controls,
    excluded,
    restorePlays,
    reset,
    choices,
    dirty: choices.length > 0 || restorePlays.length > 0,
  };
}

/** The three editors stay mounted during a page refresh. Retain in-progress
 * input on refresh but explicitly drop it on Reset or confirmed discard. */
export function useEditorClose({
  dirty,
  saving,
  reset,
  onOpenChange,
}: {
  dirty: boolean;
  saving: boolean;
  reset: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const discard = () => {
    reset();
    onOpenChange(false);
  };
  return {
    onOpenChange(next: boolean) {
      if (saving) return;
      if (!next && dirty) setConfirming(true);
      else onOpenChange(next);
    },
    confirmation: (
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Discard your changes?"
        description={<p>Your changes have not been saved.</p>}
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        onConfirm={discard}
      />
    ),
  };
}
