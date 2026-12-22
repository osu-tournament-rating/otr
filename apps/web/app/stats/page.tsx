import type { Metadata } from 'next';

import { PageFrame } from '@/components/kit/layout/PageFrame';
import RatingDistributionPanel from '@/components/stats/RatingDistributionPanel';
import TournamentsByLobbySizeChart from '@/components/stats/TournamentsByLobbySizeChart';
import TournamentsByRulesetChart from '@/components/stats/TournamentsByRulesetChart';
import TournamentsByYearChart from '@/components/stats/TournamentsByYearChart';
import TournamentVerificationChart from '@/components/stats/TournamentVerificationChart';
import { orpc } from '@/lib/orpc/orpc';

import { StatsPageHeader } from './StatsPageHeader';

export const metadata: Metadata = {
  title: 'Platform statistics',
  description: 'Tournament and rating statistics across all osu! rulesets',
};

export default async function StatsPage() {
  // A failure reaches the error screen; this page always exists.
  const { tournamentStats, ratingStats } = await orpc.stats.platform();

  return (
    <PageFrame>
      <StatsPageHeader />
      {/* grid-cols-1 lets a panel shrink below its chart's measured width. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <TournamentVerificationChart
          verificationCounts={tournamentStats.countByVerificationStatus}
        />
        <TournamentsByYearChart data={tournamentStats.verifiedByYear} />
        <TournamentsByRulesetChart data={tournamentStats.verifiedByRuleset} />
        <TournamentsByLobbySizeChart
          data={tournamentStats.verifiedByLobbySize}
        />
      </div>
      <RatingDistributionPanel
        ratingsByRuleset={ratingStats.ratingsByRuleset}
      />
    </PageFrame>
  );
}
