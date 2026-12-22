/** Manual, offline operation. This module never starts the worker. */
import { parseArgs } from 'node:util';
import { Pool } from 'pg';
import { loadRootEnv } from '../../../../lib/env/load-root-env';
import { SourceCache } from './source-cache';
import { plan } from './manifest';
import { restore } from './restore';

function positive(value: string | undefined) {
  if (value === undefined) return;
  if (
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < 1
  )
    throw new Error('Expected a positive integer');
  return Number(value);
}

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      cache: { type: 'string', multiple: true },
      tournament: { type: 'string' },
      confirm: { type: 'string' },
      batches: { type: 'string' },
    },
  });
  const [action, path] = positionals;
  if (
    positionals.length !== 2 ||
    !path ||
    !['plan', 'apply', 'rollback'].includes(action!)
  )
    throw new Error(
      'Usage: native-mode <plan|apply|rollback> <file> [--tournament id] [--cache dir] [--confirm plan-sha256] [--batches n]'
    );
  const tournament = positive(values.tournament),
    batches = positive(values.batches);
  if (action === 'plan') {
    if (values.confirm !== undefined || batches)
      throw new Error('Plan does not accept confirmation or a batch limit');
  } else if (
    tournament ||
    !values.confirm ||
    !/^[0-9a-f]{64}$/.test(values.confirm)
  ) {
    throw new Error(
      'Apply and rollback require the reviewed plan and --confirm with its SHA-256 digest'
    );
  }
  loadRootEnv();
  if (!process.env.DATABASE_URL) throw new Error('Missing DATABASE_URL');
  const cache = await SourceCache.open(values.cache ?? []);
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 1,
    application_name: 'otr-native-mode',
  });
  try {
    const client = await pool.connect();
    try {
      if (action === 'plan')
        console.log(
          JSON.stringify(await plan(client, cache, path, tournament))
        );
      else {
        const result = await restore(
          client,
          cache,
          path,
          values.confirm!,
          action === 'rollback',
          batches
        );
        console.log(JSON.stringify(result));
        if (result.stale.length) process.exitCode = 2;
      }
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

if (import.meta.main)
  main().catch((error: unknown) => {
    console.error(
      error instanceof Error
        ? error.message.replace(/postgres(?:ql)?:\/\/\S+/g, '[database]')
        : 'Native mode operation failed'
    );
    process.exitCode = 1;
  });
