'use client';

import Link from 'next/link';
import { useId, useState, type FormEvent } from 'react';
import useSWR, { useSWRConfig } from 'swr';
import { toast } from 'sonner';
import { Users } from 'lucide-react';
import { Button } from '@/components/kit/controls/Button';
import { FormFieldLabel } from '@/components/kit/controls/FormFieldLabel';
import { SectionHeader } from '@/components/kit/layout/SectionHeader';
import { Panel, PanelBody } from '@/components/kit/layout/Panel';
import { RowList, RowListItem } from '@/components/kit/layout/RowList';
import { RowListSkeleton } from '@/components/kit/feedback/Skeletons';
import { EntityLink } from '@/components/kit/tables/EntityLink';
import { Input } from '@/components/ui/input';
import SectionError from '@/components/error/SectionError';
import { formatCount, formatCountOf, formatId } from '@/lib/kit/format/number';
import { orpc } from '@/lib/orpc/orpc';
import { errorSaveToast } from '@/lib/utils/toasts';

type Detail = Awaited<ReturnType<typeof orpc.admin.getTournamentRosters>>;

function RosterLimit({ data }: { data: Detail }) {
  const id = useId();
  const { mutate } = useSWRConfig();
  const [value, setValue] = useState(data.maximum?.toString() ?? '');
  const [pending, setPending] = useState(false);
  const maximum = value === '' ? null : Number(value);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || maximum === data.maximum) return;
    setPending(true);
    try {
      await orpc.admin.updateRosterLimit({
        tournamentId: data.id,
        revision: data.revision,
        maximum,
      });
      toast.success(
        maximum === null ? 'Roster limit cleared' : 'Roster limit saved'
      );
      await mutate(
        (key) =>
          Array.isArray(key) &&
          (key[0] === 'rosterIssues' || key[0] === 'tournamentRosters')
      );
    } catch (error) {
      errorSaveToast(error);
    } finally {
      setPending(false);
    }
  }
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <div className="min-w-0 space-y-1.5">
        <FormFieldLabel
          htmlFor={id}
          info="Maximum players per team under the tournament rules, including substitutes"
        >
          Maximum roster size
        </FormFieldLabel>
        <Input
          id={id}
          type="number"
          placeholder="Unknown"
          inputMode="numeric"
          min={1}
          step={1}
          max={2147483647}
          value={value}
          disabled={pending}
          onChange={(e) => setValue(e.currentTarget.value)}
        />
      </div>
      <Button
        type="submit"
        variant="outline"
        pending={pending}
        disabled={pending || maximum === data.maximum}
      >
        {maximum === null && data.maximum !== null
          ? 'Clear limit'
          : 'Save limit'}
      </Button>
    </form>
  );
}

export default function TournamentRosters({
  tournamentId,
}: {
  tournamentId: number;
}) {
  const { data, error, isValidating, mutate } = useSWR(
    ['tournamentRosters', tournamentId],
    () => orpc.admin.getTournamentRosters({ tournamentId }),
    { shouldRetryOnError: false, revalidateOnFocus: false }
  );
  if (error?.code === 'NOT_FOUND') return null;
  if (error)
    return (
      <SectionError
        title="Rosters could not load"
        onRetry={() => void mutate()}
        retrying={isValidating}
      />
    );
  if (!data)
    return (
      <Panel>
        <RowListSkeleton rows={2} />
      </Panel>
    );
  const groups = data.groups.filter((g) => g.length > 1);
  const singles =
    data.activePlayers - groups.reduce((sum, group) => sum + group.length, 0);
  return (
    <Panel>
      <SectionHeader
        title={data.name}
        icon={Users}
        infoText={
          data.verifiedOnly
            ? 'Based on verified matches, games and scores only'
            : 'Based on eligible games in this tournament'
        }
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href={`/tournaments/${tournamentId}?tab=matches`}>
              View matches
            </Link>
          </Button>
        }
      />
      <PanelBody className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="font-medium tabular-nums">
            {formatCount(data.resolved)} of{' '}
            {data.verifiedOnly
              ? formatCountOf(data.series, 'verified match', 'verified matches')
              : formatCountOf(data.series, 'match', 'matches')}{' '}
            resolved
          </div>
          <div className="text-sm text-muted-foreground">
            {formatCountOf(data.activePlayers, 'active player')}
            {singles > 0 && (
              <>
                {' '}
                · {formatCountOf(singles, 'player')} without a known teammate
              </>
            )}
          </div>
        </div>
        {!data.locked && <RosterLimit key={data.revision} data={data} />}
      </PanelBody>
      {groups.length > 0 && (
        <details className="border-t">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
            {formatCountOf(groups.length, 'teammate group')}
          </summary>
          <div className="max-h-72 overflow-y-auto border-t">
            <RowList aria-label="Teammates">
              {groups.map((group) => (
                <RowListItem key={group[0]!.id}>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    {group.map((p) => (
                      <EntityLink href={`/players/${p.id}`} key={p.id} wrap>
                        {p.username || `Player #${formatId(p.id)}`}
                      </EntityLink>
                    ))}
                  </div>
                </RowListItem>
              ))}
            </RowList>
          </div>
        </details>
      )}
    </Panel>
  );
}
