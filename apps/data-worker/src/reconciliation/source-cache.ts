import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import { digest } from './evidence';
import type { Original, Match, Game, Source } from './types';

type File = { path: string; hash: string };
const validId = (value: number) => Number.isSafeInteger(value) && value > 0;

/** Read only the checksummed local projections. Missing files are not a
 * reason to make network calls. A corrupt file stops the run. */
export class SourceCache {
  private files = new Map<number, File>();
  private baseline = new Map<number, string>();
  private constructor() {}
  static async open(directories: string[]) {
    const cache = new SourceCache();
    for (const directory of directories) {
      const root = join(directory, 'manifest');
      const files = (await readdir(root))
        .filter((name) => name.endsWith('.sha256'))
        .sort();
      if (!files.length) throw new Error('Missing cache manifest');
      for (const file of files) {
        for (const line of (await readFile(join(root, file), 'utf8')).split(
          /\r?\n/
        )) {
          if (!line) continue;
          const entry = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
          if (!entry) throw new Error('Invalid cache checksum entry');
          const [, hash, name] = entry;
          if (name === 'baseline.csv.gz') {
            const path = join(directory, name);
            const raw = await readFile(path);
            if (digest(raw) !== hash)
              throw new Error('Baseline checksum mismatch');
            await cache.loadBaseline(raw);
          } else if (name!.startsWith('cache/')) {
            const id = Number(/^cache\/(\d+)\.json$/.exec(name!)?.[1]);
            if (!validId(id) || cache.files.has(id))
              throw new Error('Invalid or duplicate lobby in cache manifest');
            cache.files.set(id, { path: join(directory, name!), hash: hash! });
          }
        }
      }
    }
    return cache;
  }
  async get(id: number): Promise<Source | undefined> {
    const file = this.files.get(id);
    if (!file) return undefined;
    const bytes = await readFile(file.path);
    if (digest(bytes) !== file.hash)
      throw new Error('Cache checksum mismatch for lobby ' + id);
    const payload = JSON.parse(bytes.toString()) as {
      matchId: number;
      games: Original[];
    };
    if (payload.matchId !== id || !Array.isArray(payload.games))
      throw new Error('Cache identity mismatch for lobby ' + id);
    const games = new Map<number, Original>();
    for (const game of payload.games) {
      if (
        !validId(game.id) ||
        games.has(game.id) ||
        !Array.isArray(game.scores) ||
        game.scores.some((s) => !validId(s.user_id)) ||
        new Set(game.scores.map((s) => s.user_id)).size !== game.scores.length
      )
        throw new Error('Invalid or duplicate game or player in lobby ' + id);
      games.set(game.id, game);
    }
    return { digest: file.hash, games };
  }

  // The original comparison exported only numeric keys, flags and UTC
  // timestamps, without quoted columns. Keep one digest per game.
  private async loadBaseline(bytes: Buffer) {
    const input = createGunzip();
    input.end(bytes);
    let first = true,
      id = 0,
      rows: string[] = [];
    const flush = () => {
      if (!rows.length) return;
      if (!validId(id) || this.baseline.has(id))
        throw new Error('Invalid or repeated baseline game');
      this.baseline.set(id, digest(rows.join('\n')));
      rows = [];
    };
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (first) {
        if (
          line !==
          'game_id,match_id,tournament_id,osu_match_id,osu_game_id,osu_beatmap_id,team_type,game_status,score_id,player_id,osu_player_id,team,resolved_team,score_status,is_lazer,protected_team,game_updated_utc,score_updated_utc'
        )
          throw new Error('Invalid baseline header');
        first = false;
        continue;
      }
      const fields = line.split(',');
      if (fields.length !== 18 || line.includes('"'))
        throw new Error('Invalid baseline row');
      const next = Number(fields[0]);
      if (next !== id) flush();
      id = next;
      rows.push(line);
    }
    flush();
    if (first || !id) throw new Error('Empty baseline');
  }

  unchanged = (m: Match, g: Game) => {
    // A partial supplement can corroborate an audit. It cannot authorize
    // an unaudited backfill without the original comparison snapshot.
    if (!this.baseline.size) return false;
    const rows = g.scores.map((s) =>
      [
        g.id,
        m.id,
        m.tournamentId,
        m.osuId,
        g.osuId,
        g.beatmap,
        g.mode,
        g.status,
        s.id,
        s.playerId,
        s.osuPlayerId,
        s.team,
        null,
        s.status,
        m.isLazer ? 't' : 'f',
        s.locked ? 't' : 'f',
        g.updated,
        s.updated,
      ].join(',')
    );
    return this.baseline.get(g.id) === digest(rows.join('\n'));
  };
}
