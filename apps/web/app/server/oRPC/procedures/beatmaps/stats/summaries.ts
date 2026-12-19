import type {
  BeatmapModScoreDistribution,
  BeatmapTierBreakdown,
  BeatmapTierScoreSummary,
  BeatmapUsagePoint,
} from '@/lib/orpc/schema/beatmapStats';
import { tierNames } from '@/lib/utils/tierData';

/** Groups below this many verified scores are noise for a box plot. */
export const SCORE_DISTRIBUTION_MIN_GROUP_SIZE = 5;

/** Clamps a stored accuracy aggregate into the 0–1 the response schema allows. */
export function toAccuracyFraction(
  value: number | string | null
): number | null {
  if (value == null) return null;

  const fraction = Number(value);
  if (!Number.isFinite(fraction)) return null;

  return Math.min(1, Math.max(0, fraction));
}

type ScoreQuartiles = Omit<BeatmapModScoreDistribution, 'mods'>;

export function scoreQuartiles(row: ScoreQuartiles): ScoreQuartiles {
  return {
    scoreCount: Number(row.scoreCount),
    minScore: Number(row.minScore),
    p20Score: Math.round(Number(row.p20Score)),
    p25Score: Math.round(Number(row.p25Score)),
    medianScore: Math.round(Number(row.medianScore)),
    p75Score: Math.round(Number(row.p75Score)),
    maxScore: Number(row.maxScore),
  };
}

type TierRow = Omit<BeatmapTierScoreSummary, 'tier'> & { tierIndex: number };

export function summarizeTiers(
  tierBreakdownRows: TierRow[],
  chartedScoreCount: number
): BeatmapTierBreakdown {
  // Sparse tiers are dropped from the rows but still counted in ratedScoreCount.
  let ratedScoreCount = 0;
  const tiers: BeatmapTierScoreSummary[] = [];
  for (const row of tierBreakdownRows) {
    const scoreCount = Number(row.scoreCount);
    ratedScoreCount += scoreCount;

    if (scoreCount < SCORE_DISTRIBUTION_MIN_GROUP_SIZE) continue;

    const tier = tierNames[Number(row.tierIndex)];
    if (tier == null) continue;

    tiers.push({
      tier,
      ...scoreQuartiles(row),
      minAccuracy: toAccuracyFraction(row.minAccuracy),
      p20Accuracy: toAccuracyFraction(row.p20Accuracy),
      p25Accuracy: toAccuracyFraction(row.p25Accuracy),
      medianAccuracy: toAccuracyFraction(row.medianAccuracy),
      p75Accuracy: toAccuracyFraction(row.p75Accuracy),
      maxAccuracy: toAccuracyFraction(row.maxAccuracy),
    });
  }

  return {
    ratedScoreCount,
    totalScoreCount: chartedScoreCount,
    tiers,
  };
}

function quarterIndex(date: Date) {
  return date.getFullYear() * 4 + Math.floor(date.getMonth() / 3);
}

type PoolUsage = {
  tournamentId: number;
  firstPlayedAt: string | null;
  tournamentStartTime: string | null;
};

export function summarizeUsageOverTime(
  usageRows: { quarter: string; gameCount: number }[],
  tournamentRows: PoolUsage[],
  today: Date
): BeatmapUsagePoint[] {
  const pooled = new Map<number, Set<number>>();
  for (const row of tournamentRows) {
    const date = row.firstPlayedAt ?? row.tournamentStartTime;
    if (!date) continue;
    const quarter = quarterIndex(new Date(date));
    const ids = pooled.get(quarter) ?? new Set<number>();
    ids.add(row.tournamentId);
    pooled.set(quarter, ids);
  }

  const games = new Map<number, number>();
  for (const row of usageRows) {
    const [year, quarter] = row.quarter.split('-Q').map(Number);
    games.set(year * 4 + quarter - 1, Number(row.gameCount));
  }

  const quarters = [...games.keys(), ...pooled.keys()];
  if (!quarters.length) return [];

  // Keep idle quarters visible through today, including across year boundaries.
  const end = Math.max(quarterIndex(today), ...quarters);
  const result: BeatmapUsagePoint[] = [];
  for (let index = Math.min(...quarters); index <= end; index++) {
    result.push({
      quarter: `${Math.floor(index / 4)}-Q${(index % 4) + 1}`,
      gameCount: games.get(index) ?? 0,
      pooledCount: pooled.get(index)?.size ?? 0,
    });
  }
  return result;
}
