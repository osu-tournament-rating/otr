import { Ruleset } from '@otr/core/osu';
import { ChartNoAxesColumnIncreasing, TriangleAlert } from 'lucide-react';
import { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { cache, Suspense } from 'react';
import { z } from 'zod';

import SectionErrorBoundary from '@/components/error/SectionErrorBoundary';
import { Callout } from '@/components/kit/feedback/Callout';
import { EmptyState } from '@/components/kit/feedback/EmptyState';
import { PageFrame } from '@/components/kit/layout/PageFrame';
import { Panel } from '@/components/kit/layout/Panel';
import { SectionHeader } from '@/components/kit/layout/SectionHeader';
import PlayerBeatmapsList from '@/components/player/PlayerBeatmapsList';
import PlayerHero from '@/components/player/PlayerHero';
import PlayerModCountChart from '@/components/player/PlayerModCountChart';
import PlayerModStatsChart from '@/components/player/PlayerModStatsChart';
import PlayerOpponentsChart from '@/components/player/PlayerOpponentsChart';
import PlayerRatingChart from '@/components/player/PlayerRatingChart';
import PlayerRatingStats from '@/components/player/PlayerRatingStats';
import {
  PlayerBeatmapsSkeleton,
  PlayerTournamentsSkeleton,
} from '@/components/player/PlayerSectionSkeletons';
import PlayerTeammatesChart from '@/components/player/PlayerTeammatesChart';
import PlayerTournamentsList from '@/components/player/PlayerTournamentsList';
import { resolvePlayerFromKey } from '@/lib/db/player-resolve';
import { getPlayerBeatmapsCached } from '@/lib/orpc/queries/playerBeatmaps';
import { getPlayerStats } from '@/lib/orpc/queries/playerStats';
import { getPlayerTournamentHistoryCached } from '@/lib/orpc/queries/playerTournaments';
import type { PlayerRatingAdjustment } from '@/lib/orpc/schema/playerStats';
import {
  fetchOrpcOrNotFound,
  parseParamsOrNotFound,
} from '@/lib/orpc/server-helpers';

const INITIAL_BEATMAPS_LIMIT = 3;

type PageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

const playerPageParamsSchema = z.object({
  id: z.string().min(1),
});

// Junk filter params fall back to the defaults instead of failing the page.
const playerPageFilterSchema = z.object({
  ruleset: z.coerce.number().pipe(z.enum(Ruleset)).optional().catch(undefined),
  dateMin: z.coerce.date().optional().catch(undefined),
  dateMax: z.coerce.date().optional().catch(undefined),
});

type PlayerPageFilter = z.infer<typeof playerPageFilterSchema>;

// Share the identity lookup between metadata and the page for this request.
const getPlayerIdentity = cache(resolvePlayerFromKey);

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const parsed = playerPageParamsSchema.safeParse(await params);
  const player = parsed.success
    ? await getPlayerIdentity(parsed.data.id)
    : null;
  return { title: player?.username ?? 'Player not found' };
}

async function PlayerTournaments({
  playerId,
  filter,
  adjustments,
}: {
  playerId: number;
  filter: PlayerPageFilter;
  adjustments: PlayerRatingAdjustment[];
}) {
  const tournaments = await getPlayerTournamentHistoryCached(
    playerId,
    filter.dateMin,
    filter.dateMax,
    filter.ruleset
  );

  return (
    <PlayerTournamentsList
      tournaments={tournaments}
      adjustments={adjustments}
    />
  );
}

async function PlayerBeatmaps({
  playerId,
  ruleset,
}: {
  playerId: number;
  ruleset: Ruleset;
}) {
  const { beatmaps, totalCount } = await getPlayerBeatmapsCached(
    playerId,
    ruleset,
    INITIAL_BEATMAPS_LIMIT,
    0
  );

  return (
    <PlayerBeatmapsList
      playerId={playerId}
      ruleset={ruleset}
      initialBeatmaps={beatmaps}
      totalCount={totalCount}
    />
  );
}

export default async function PlayerPage(props: PageProps) {
  const searchParams = await props.searchParams;
  const { id } = parseParamsOrNotFound(
    playerPageParamsSchema,
    await props.params
  );
  // Next encodes the page segment but passes metadata the decoded key.
  const key = decodeURIComponent(id);
  const player = await getPlayerIdentity(key);
  if (!player) notFound();

  const canonicalPlayerId = player.id;
  if (String(canonicalPlayerId) !== key) {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(searchParams)) {
      if (value !== undefined)
        query.set(name, Array.isArray(value) ? value[0] : value);
    }
    redirect(`/players/${canonicalPlayerId}${query.size ? `?${query}` : ''}`);
  }

  const filter = playerPageFilterSchema.parse(searchParams);
  const playerData = await fetchOrpcOrNotFound(() =>
    getPlayerStats({ id: canonicalPlayerId, ...filter })
  );

  // The stats resolve a missing or invalid ruleset to the player's default
  const currentRuleset = playerData.ruleset;

  const chartHighestRating = playerData.rating?.adjustments?.length
    ? playerData.rating.adjustments.reduce(
        (max, adjustment) => Math.max(max, adjustment.ratingAfter),
        playerData.rating.adjustments[0].ratingAfter
      )
    : (playerData.matchStats?.highestRating ?? undefined);

  return (
    <PageFrame>
      <PlayerHero
        player={playerData.playerInfo}
        ruleset={currentRuleset}
        inactive={playerData.rating?.inactive}
      />
      {playerData.playerInfo.restricted ? (
        // Says why the player is missing from the leaderboard; the rest of
        // the profile stays as it is.
        <Callout
          tone="danger"
          icon={TriangleAlert}
          data-testid="player-restricted-notice"
        >
          Restricted on osu!
        </Callout>
      ) : null}

      {playerData.rating ? (
        <>
          <PlayerRatingStats rating={playerData.rating} />
          <PlayerRatingChart
            adjustments={playerData.rating.adjustments}
            highestRating={chartHighestRating ?? undefined}
          />
          <div className="grid gap-4 md:grid-cols-2">
            <PlayerModStatsChart modStats={playerData.modStats} />
            <PlayerModCountChart modStats={playerData.modStats} />
            <PlayerTeammatesChart
              teammates={playerData.frequentTeammates}
              ruleset={currentRuleset}
            />
            <PlayerOpponentsChart
              opponents={playerData.frequentOpponents}
              ruleset={currentRuleset}
            />
          </div>
        </>
      ) : (
        <Panel>
          <SectionHeader icon={ChartNoAxesColumnIncreasing} title="Rating" />
          <EmptyState
            icon={ChartNoAxesColumnIncreasing}
            title="No rating data"
            titleAs="h3"
            description="This player has no rating data for the selected ruleset."
          />
        </Panel>
      )}

      <SectionErrorBoundary title="Tournament history could not load">
        <Suspense
          fallback={
            <PlayerTournamentsSkeleton label="Loading tournament history" />
          }
        >
          <PlayerTournaments
            playerId={canonicalPlayerId}
            filter={{ ...filter, ruleset: currentRuleset }}
            adjustments={playerData.rating?.adjustments ?? []}
          />
        </Suspense>
      </SectionErrorBoundary>

      <SectionErrorBoundary title="Pooled beatmaps could not load">
        <Suspense
          fallback={<PlayerBeatmapsSkeleton label="Loading pooled beatmaps" />}
        >
          <PlayerBeatmaps
            playerId={canonicalPlayerId}
            ruleset={currentRuleset}
          />
        </Suspense>
      </SectionErrorBoundary>
    </PageFrame>
  );
}
