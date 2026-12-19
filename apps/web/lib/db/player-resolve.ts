import { eq, ilike, type SQL } from 'drizzle-orm';

import { players } from '@otr/core/db/schema';
import { escapeLikePattern } from '@/app/server/oRPC/procedures/shared/likePattern';
import { db } from '@/lib/db';

async function findPlayer(where: SQL) {
  const [player] = await db
    .select({ id: players.id, username: players.username })
    .from(players)
    .where(where)
    .limit(1);
  return player ?? null;
}

/** Numeric profile links prefer the o!TR ID, then the osu! ID, then the name. */
export async function resolvePlayerFromKey(key: string) {
  const trimmed = key.trim();
  if (!trimmed) return null;

  if (/^[0-9]+$/.test(trimmed)) {
    const numericKey = Number(trimmed);
    const byId = await findPlayer(eq(players.id, numericKey));
    if (byId) return byId;

    const byOsuId = await findPlayer(eq(players.osuId, numericKey));
    if (byOsuId) return byOsuId;
  }

  return findPlayer(ilike(players.username, escapeLikePattern(trimmed)));
}
