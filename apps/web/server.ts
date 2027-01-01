import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import next from 'next';

import { loadRootEnv } from '../../lib/env/load-root-env';

loadRootEnv();
const { values } = parseArgs({
  options: {
    dev: { type: 'boolean' },
    port: { type: 'string', short: 'p' },
    hostname: { type: 'string', short: 'H' },
  },
});
const port = Number(values.port ?? process.env.PORT ?? 3000);
const hostname = values.hostname ?? '0.0.0.0';
const dev = !!values.dev;
const app = next({ dev, hostname, port });
await app.prepare();
const server = createServer(app.getRequestHandler());

const { attachJobFeed } = await import('./lib/jobs/socket-server');
attachJobFeed(server);
server.listen(port, hostname);
