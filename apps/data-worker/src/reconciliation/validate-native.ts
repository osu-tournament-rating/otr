/** Release checks and explicit statistics publication. Never starts a worker. */
import { readFile } from 'node:fs/promises';
import { digest } from './evidence';
import { parseArgs } from 'node:util';
import { Pool } from 'pg';
import { loadRootEnv } from '../../../../lib/env/load-root-env';
import { capture, validate, ratingCheck } from './gate';
import { approvedManifest } from './manifest';
import { checkResults } from './results';

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      plan: { type: 'string' },
      confirm: { type: 'string' },
      approve: { type: 'string' },
    },
  });
  const [action, file] = positionals;
  if (!file || positionals.length !== 2 || !action)
    throw new Error('Supply a command and snapshot file');
  loadRootEnv();
  if (!process.env.DATABASE_URL) throw new Error('Missing DATABASE_URL');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 1,
    application_name: 'otr-validate',
  });
  try {
    const db = await pool.connect();
    try {
      if (action === 'ratings' || action === 'compare-ratings') {
        console.log(
          JSON.stringify(await ratingCheck(db, file, action === 'ratings'))
        );
        return;
      }
      if (!values.plan || !values.confirm)
        throw new Error('Supply --plan and --confirm with its SHA-256 digest');
      const manifest = await approvedManifest(values.plan, values.confirm);
      switch (action) {
        case 'capture':
          console.log(JSON.stringify(await capture(db, manifest, file)));
          break;
        case 'canary':
        case 'reverted':
        case 'verify':
        case 'publish':
          console.log(
            JSON.stringify(
              await validate(db, manifest, file, action, values.approve)
            )
          );
          break;
        case 'results': {
          const receipt = await db.query(
            'SELECT snapshot_hash FROM native_mode_publications WHERE plan_hash=$1',
            [manifest.hash]
          );
          if (receipt.rows[0]?.snapshot_hash !== digest(await readFile(file)))
            throw new Error('No publication for this plan and snapshot');
          console.log(JSON.stringify(await checkResults(db, manifest.hash)));
          break;
        }
        default:
          throw new Error('Unknown rollout command');
      }
    } finally {
      db.release();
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
        : 'Release checks failed'
    );
    process.exitCode = 1;
  });
