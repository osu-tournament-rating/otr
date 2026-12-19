import { expect, test } from 'bun:test';

import { summarizeTiers, summarizeUsageOverTime } from '../stats/summaries';

test('usage counts a pool once at first play and includes idle quarters through today', () => {
  const played = {
    tournamentId: 1,
    tournamentStartTime: '2025-09-14',
    firstPlayedAt: '2025-10-14',
  };
  const unplayed = {
    tournamentId: 2,
    tournamentStartTime: '2026-05-14',
    firstPlayedAt: null,
  };
  const points = summarizeUsageOverTime(
    [{ quarter: '2025-Q4', gameCount: 3 }],
    [played, played, unplayed],
    new Date(2026, 7, 1)
  );
  expect(points).toEqual([
    { quarter: '2025-Q4', gameCount: 3, pooledCount: 1 },
    { quarter: '2026-Q1', gameCount: 0, pooledCount: 0 },
    { quarter: '2026-Q2', gameCount: 0, pooledCount: 1 },
    { quarter: '2026-Q3', gameCount: 0, pooledCount: 0 },
  ]);
});

test('sparse tiers count toward the rated total but only five or more scores make a box plot', () => {
  const scores = {
    minScore: 100,
    p20Score: 101.6,
    p25Score: 102,
    medianScore: 103.5,
    p75Score: 106,
    maxScore: 110,
    minAccuracy: null,
    p20Accuracy: null,
    p25Accuracy: null,
    medianAccuracy: null,
    p75Accuracy: null,
    maxAccuracy: null,
  };
  const breakdown = summarizeTiers(
    [
      { ...scores, tierIndex: 0, scoreCount: 4 },
      { ...scores, tierIndex: 1, scoreCount: 5 },
    ],
    12
  );

  expect(breakdown.ratedScoreCount).toBe(9);
  expect(breakdown.totalScoreCount).toBe(12);
  expect(breakdown.tiers).toHaveLength(1);
  expect(breakdown.tiers[0]).toMatchObject({
    tier: 'Silver',
    scoreCount: 5,
    p20Score: 102,
    medianScore: 104,
    medianAccuracy: null,
  });
});
