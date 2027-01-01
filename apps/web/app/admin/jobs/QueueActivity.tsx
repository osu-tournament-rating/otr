'use client';

import { Activity } from 'lucide-react';
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts';

import { ChartLegend } from '@/components/kit/charts/ChartLegend';
import { ChartTooltipContent } from '@/components/kit/charts/ChartTooltip';
import { Panel, PanelBody } from '@/components/kit/layout/Panel';
import { SectionHeader } from '@/components/kit/layout/SectionHeader';
import { StatTile, StatTileGrid } from '@/components/kit/layout/StatTile';
import { Badge } from '@/components/kit/status/Badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useIsNarrowChart } from '@/lib/hooks/useMediaQuery';
import { getJobQueueLabel } from '@/lib/jobs/presentation';
import { JobQueue } from '@otr/core/jobs/enums';
import { ChartContainer, ChartTooltip } from '@/components/ui/chart';
import {
  CHART_CURSOR,
  CHART_LINE_WIDTH,
  CHART_MARGIN,
  chartAxisProps,
  chartGridProps,
  chartValueAxisProps,
  niceAxisProps,
} from '@/lib/kit/charts/axis';
import { formatCountTick } from '@/lib/kit/charts/format';
import { getNiceTicks } from '@/lib/kit/charts/ticks';
import { seriesColor } from '@/lib/kit/color/categorical';
import { formatCount, formatCountOf } from '@/lib/kit/format/number';
import { JOB_QUEUES, type JobQueueSummary } from '@/lib/orpc/schema/jobs';

const series = [
  { key: 'ready', label: 'Queued' },
  { key: 'running', label: 'Running' },
  { key: 'delayed', label: 'Delayed' },
] as const;

function totals(all: JobQueueSummary[], queue?: JobQueue) {
  const rows = queue ? all.filter((row) => row.queue === queue) : all;
  const sum = (key: keyof Omit<JobQueueSummary, 'queue'>) =>
    rows.reduce((total, row) => total + row[key], 0);
  return {
    ready: sum('ready'),
    running: sum('running'),
    delayed: sum('delayed'),
    completed: sum('completed'),
    players: sum('players'),
  };
}

export type Sample = { rows: JobQueueSummary[]; time: number };

export function QueueActivity({
  rows,
  queue,
  onQueueChange,
  history,
  status,
}: {
  rows: JobQueueSummary[];
  queue?: JobQueue;
  onQueueChange: (queue?: JobQueue) => void;
  history: Sample[];
  status: string;
}) {
  const narrow = useIsNarrowChart();
  const current = totals(rows, queue);
  const latest = history.at(-1)?.time ?? 0;
  const data = history.map((point) => ({
    ...totals(point.rows, queue),
    seconds: Math.round((point.time - latest) / 1000),
  }));
  const peak = Math.max(
    1,
    ...data.flatMap((point) => series.map(({ key }) => point[key]))
  );
  return (
    <Panel>
      <SectionHeader
        icon={Activity}
        title="Queue activity"
        actions={
          <Select
            value={queue ?? 'all'}
            onValueChange={(next) =>
              onQueueChange(JOB_QUEUES.find((option) => option === next))
            }
          >
            <SelectTrigger
              aria-label="Queue"
              className="h-8 w-44 bg-background dark:bg-input/50 dark:shadow-none"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All queues</SelectItem>
              {JOB_QUEUES.map((option) => (
                <SelectItem key={option} value={option}>
                  {getJobQueueLabel(option)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
        meta={
          <Badge tone={status === 'Live' ? 'success' : 'warning'}>
            {status}
          </Badge>
        }
      />
      <PanelBody className="flex flex-col gap-4">
        <StatTileGrid columns={4}>
          <StatTile
            label="Queued"
            value={formatCount(current.ready)}
            sub="Ready to start"
          />
          <StatTile
            label="Running"
            value={formatCount(current.running)}
            sub="Claimed by a worker"
          />
          <StatTile
            label="Delayed"
            value={formatCount(current.delayed)}
            sub="Scheduled or retrying"
          />
          <StatTile
            label="Done in 60s"
            value={formatCount(current.completed)}
            sub={
              !queue ||
              queue === JobQueue.OsuFetch ||
              queue === JobQueue.OsuTrackFetch
                ? formatCountOf(
                    current.players,
                    'player fetch',
                    'player fetches'
                  )
                : 'Successful jobs'
            }
          />
        </StatTileGrid>
        <ChartLegend
          marker="line"
          items={series.map((item, index) => ({
            ...item,
            color: seriesColor(index),
          }))}
        />
        <ChartContainer config={{}} className="aspect-auto h-44 w-full">
          <LineChart
            data={status === 'Live' ? data : []}
            margin={{ ...CHART_MARGIN, right: 18 }}
          >
            <CartesianGrid {...chartGridProps} />
            <XAxis
              {...chartAxisProps}
              type="number"
              dataKey="seconds"
              domain={[-60, 0]}
              ticks={narrow ? [-60, -30, 0] : [-60, -45, -30, -15, 0]}
              interval={0}
              tickFormatter={(s) => (s === 0 ? 'Now' : Math.abs(s) + 's ago')}
            />
            <YAxis
              {...chartValueAxisProps}
              {...niceAxisProps(getNiceTicks(0, peak, { integer: true }))}
              tickFormatter={formatCountTick}
            />
            <ChartTooltip
              cursor={CHART_CURSOR.line}
              content={
                <ChartTooltipContent
                  labelFormatter={(s) =>
                    Number(s) === 0 ? 'Now' : Math.abs(Number(s)) + 's ago'
                  }
                  valueFormatter={formatCountTick}
                />
              }
            />
            {series.map(({ key, label }, index) => (
              <Line
                key={key}
                type="stepAfter"
                name={label}
                dataKey={key}
                stroke={seriesColor(index)}
                strokeWidth={CHART_LINE_WIDTH}
                isAnimationActive={false}
                dot={data.length === 1}
              />
            ))}
          </LineChart>
        </ChartContainer>
      </PanelBody>
    </Panel>
  );
}
