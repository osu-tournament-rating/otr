import { describe, it, expect } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { digest, compare } from '../evidence';
import { SourceCache } from '../source-cache';
import { match, missing, original } from './fixtures';

describe('source cache identity', () => {
  it('requires the original baseline, including the same score IDs, versions and status', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'otr-source-'));
    try {
      await mkdir(join(dir, 'manifest'));
      await mkdir(join(dir, 'cache'));
      const g = missing(),
        m = match(g),
        source = original(g);
      const payload = JSON.stringify({
        matchId: m.osuId,
        games: [...source.games.values()],
      });
      const list = join(dir, 'manifest', '00000.sha256');
      await writeFile(join(dir, 'cache', '3.json'), payload);
      await writeFile(list, digest(payload) + '  cache/3.json\n');
      const partial = await SourceCache.open([dir]);
      expect(
        compare(m, await partial.get(m.osuId), partial.unchanged).changes
      ).toEqual([]);
      const raw = gzipSync(
        'game_id,match_id,tournament_id,osu_match_id,osu_game_id,osu_beatmap_id,team_type,game_status,score_id,player_id,osu_player_id,team,resolved_team,score_status,is_lazer,protected_team,game_updated_utc,score_updated_utc\n' +
          '10,2,4,3,110,210,2,4,100,100,300,1,,4,f,f,2025-06-01 00:00:00,2025-06-01 00:00:00\n' +
          '10,2,4,3,110,210,2,4,101,101,301,2,,4,f,f,2025-06-01 00:00:00,2025-06-01 00:00:00\n'
      );
      await writeFile(join(dir, 'baseline.csv.gz'), raw);
      await writeFile(
        join(dir, 'manifest', 'baseline.sha256'),
        digest(raw) + '  baseline.csv.gz\n'
      );
      const cache = await SourceCache.open([dir]);
      const src = await cache.get(3);
      expect(compare(m, src, cache.unchanged).changes[0]?.evidence).toBe(
        'cache'
      );
      g.scores[0]!.updated = '2026-01-01 00:00:00';
      expect(compare(m, src, cache.unchanged).held).toEqual([
        { game: 10, reason: 'changed' },
      ]);
      await writeFile(join(dir, 'cache', '3.json'), payload + ' ');
      await expect(cache.get(3)).rejects.toThrow('checksum');
      await writeFile(list, digest(payload) + '  cache/../3.json\n');
      await expect(SourceCache.open([dir])).rejects.toThrow('Invalid');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
