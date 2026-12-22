/** Preview entry point. No production bootstrap, fetch clients or schedulers. */
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import { dbSchema } from '@otr/core/db';
import { JobQueue } from '@otr/core/jobs';

import { createAutomationWorker } from './automation-checks/create-worker';
import type { DatabaseClient } from './db';
import { JobRunner } from './jobs/runner';
import { consoleLogger, type Logger } from './logging/logger';
import { startMetricsServer } from './metrics';

export function previewDatabase(
  value: string | undefined,
  number: string | undefined
): PoolConfig {
  if (!number || !/^[1-9]\d*$/.test(number) || !value || !URL.canParse(value))
    throw new Error('Missing preview database or pull request number');

  const url = new URL(value);
  const database = 'otr_pr_' + number;
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    url.pathname !== '/' + database ||
    url.search ||
    url.hash ||
    !url.username
  )
    throw new Error('Checks require the database of this pull request');

  // Only the socket relay has a network. Do not accept a host, socket or
  // database override from the connection string.
  return {
    host: '/run/otr-checks',
    port: 5432,
    database,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    application_name: 'otr-preview-checks',
    connectionTimeoutMillis: 5000,
    max: 4,
  };
}

export function previewRunner(db: DatabaseClient, logger: Logger) {
  const runner = new JobRunner({
    db,
    logger,
    onlyQueue: JobQueue.TournamentChecks,
  });
  runner.register(createAutomationWorker(db, logger, false).registration());
  return runner;
}

async function main() {
  const config = previewDatabase(
    process.env.DATABASE_URL,
    process.env.PREVIEW_PR_NUMBER
  );
  const pool = new Pool(config);
  const { rows } = await pool.query('SELECT current_database() AS name');
  if (rows[0]?.name !== config.database)
    throw new Error('Unexpected preview database');

  const runner = previewRunner(
    drizzle(pool, { schema: dbSchema }),
    consoleLogger
  );
  runner.start();
  const server = startMetricsServer(() => runner.isHealthy());

  const stop = async () => {
    server.stop(true);
    await runner.stop();
    await pool.end();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (import.meta.main)
  main().catch(() => {
    consoleLogger.error(
      'Could not start tournament checks on the preview database'
    );
    process.exit(1);
  });
