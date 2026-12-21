import { describe, expect, it } from 'bun:test';
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '../..');
const workflow = Bun.YAML.parse(
  readFileSync(resolve(root, '.github/workflows/preview.yml'), 'utf8')
) as {
  jobs: {
    deploy: { steps: { name: string; run?: string }[] };
    authorize: { steps: { run: string }[] };
  };
};

// Exercise the authorization step with a local substitute for GitHub. No
// checkout, credential, build or deployment is involved.
function authorize(
  labels: string[],
  author = 'maintainer',
  file = 'apps/data-worker/src/index.ts',
  commenter = ''
) {
  const pull = {
    head: { sha: 'test', repo: { full_name: 'org/otr' } },
    base: { ref: 'master', repo: { default_branch: 'master' } },
    state: 'open',
    user: { login: author },
    labels: labels.map((name) => ({ name })),
  };
  const result = Bun.spawnSync({
    cmd: [
      'bash',
      '-c',
      `
      GITHUB_OUTPUT=$(mktemp)
      trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"' EXIT
      gh() {
        if [[ "$2" == */files ]]; then echo "$FILE"; else echo "$PULL"; fi
      }
      ${workflow.jobs.authorize.steps[0]!.run}`,
    ],
    env: {
      PATH: process.env.PATH,
      TRUSTED: 'maintainer',
      REPO: 'org/otr',
      PR_NUMBER: '123',
      PULL: JSON.stringify(pull),
      FILE: file,
      EVENT: commenter ? 'issue_comment' : 'pull_request',
      ACTION: commenter ? 'created' : 'labeled',
      COMMENT_AUTHOR: commenter,
    },
  });
  expect(result.exitCode).toBe(0);
  return result.stdout.toString().trim().split('\n');
}

describe('opt-in tournament checks', () => {
  const labels = ['preview', 'preview:checks'];

  it('keeps the worker offline and forwards only the database settings', () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'otr-compose-checks-'));
    try {
      copyFileSync(
        resolve(root, 'docker-compose-preview.yml'),
        resolve(dir, 'compose.yaml')
      );
      writeFileSync(
        resolve(dir, '.env'),
        [
          'IMAGE_TAG=pr-123',
          'PREVIEW_PR_NUMBER=123',
          'CHECKS_USER=1001:1001',
          'DOCKER_DATABASE_URL=postgres://worker:placeholder@otr-dev-db/otr_pr_123',
          'BETTER_AUTH_SECRET=web-only',
          'DATA_WORKER_OSU_CLIENT_SECRET=not-for-checks',
          'TS_CLIENT_ID=local',
          'TS_CLIENT_SECRET=secret',
          'PREVIEW_HOSTNAME=localhost',
          'PREVIEW_URL=http://localhost',
        ].join('\n')
      );
      const config = (checks: boolean) => {
        const result = Bun.spawnSync({
          cmd: [
            'docker',
            'compose',
            '-p',
            'otr-test',
            ...(checks ? ['--profile', 'checks'] : []),
            'config',
            '--format',
            'json',
          ],
          cwd: dir,
          env: { PATH: process.env.PATH, HOME: process.env.HOME },
        });
        expect(result.exitCode).toBe(0);
        return JSON.parse(result.stdout.toString()).services;
      };
      const plain = config(false);
      expect(plain.checks).toBeUndefined();
      expect(plain['checks-db']).toBeUndefined();
      const active = config(true);
      expect(active.checks.user).toBe('1001:1001');
      expect(active['checks-db'].user).toBe('1001:1001');
      expect(active.checks.network_mode).toBe('none');
      expect(active.checks.networks).toBeUndefined();
      expect(active.checks.environment).toEqual({
        PREVIEW_PR_NUMBER: '123',
        DATABASE_URL: 'postgres://worker:placeholder@otr-dev-db/otr_pr_123',
      });
      expect(active['checks-db'].environment ?? {}).toEqual({});
      expect(active.checks.volumes).toEqual([
        expect.objectContaining({
          target: '/run/otr-checks',
          read_only: true,
          type: 'bind',
        }),
      ]);
      expect(active['checks-db'].volumes[0].source).toBe(
        active.checks.volumes[0].source
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses the default migration files only for a checks clone behind master', () => {
    const upload = workflow.jobs.deploy.steps.find(
      (step) => step.name === 'Upload preview assets'
    )!.run!;
    const dir = mkdtempSync(resolve(tmpdir(), 'otr-preview-files-'));
    try {
      copyFileSync(
        resolve(root, 'docker-compose-preview.yml'),
        resolve(dir, 'docker-compose-preview.yml')
      );
      const sql = resolve(dir, 'runner/migrations/apps/web/drizzle');
      mkdirSync(sql, { recursive: true });
      writeFileSync(resolve(sql, 'new.sql'), 'SELECT 1');
      mkdirSync(resolve(dir, 'preview/ts-config'), { recursive: true });
      const prepare = (checks: boolean, behind: boolean) => {
        const host = resolve(dir, 'host');
        mkdirSync(host, { recursive: true });
        const result = Bun.spawnSync({
          cmd: [
            'bash',
            '-c',
            `
            ssh() { :; }
            scp() {
              # Copy the staged assets into an isolated preview directory.
              shift 3
              cp -R "\${@:1:$#-1}" "$PREVIEW_REMOTE_PATH/"
            }
            ${upload}`,
          ],
          cwd: dir,
          env: {
            PATH: process.env.PATH,
            ENV_CONTENT:
              'DOCKER_DATABASE_URL=postgres://test:local@otr-dev-db/otr_dev',
            PREVIEW_REMOTE_PATH: host,
            PR_NUMBER: '123',
            PREVIEW_HOSTNAME: 'local',
            PREVIEW_URL: 'https://localhost',
            SSH_USER: 'test',
            SSH_HOST: 'local',
            TS_CLIENT_ID: 'local',
            TS_CLIENT_SECRET: 'local',
            PREVIEW_DB: checks ? 'otr_pr_123' : 'otr_dev',
            CHECKS: String(checks),
            BEHIND: String(behind),
            RUNNER_TEMP: resolve(dir, 'runner'),
          },
        });
        if (result.exitCode !== 0) throw new Error(result.stderr.toString());
        const config = Bun.spawnSync({
          cmd: [
            'docker',
            'compose',
            '-p',
            'otr-test',
            '--profile',
            'migrate',
            'config',
            '--format',
            'json',
          ],
          cwd: host,
          env: { PATH: process.env.PATH, HOME: process.env.HOME },
        });
        if (config.exitCode !== 0) throw new Error(config.stderr.toString());
        return JSON.parse(config.stdout.toString()).services.migrate;
      };
      const clone = prepare(true, true);
      expect(clone.volumes).toMatchObject([
        { target: '/app/apps/web/drizzle', read_only: true },
      ]);
      expect(
        readFileSync(resolve(clone.volumes[0].source, 'new.sql'), 'utf8')
      ).toBe('SELECT 1');
      // A redeploy on the same host must not reuse an old override.
      expect(prepare(true, false).volumes ?? []).toHaveLength(0);
      expect(prepare(false, true).volumes ?? []).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('allows a worker-only change with both labels', () => {
    const output = authorize(labels);
    expect(output).toContain('deploy=true');
    expect(output).toContain('checks=true');
  });
  it('keeps normal web previews free of workers', () => {
    const output = authorize(
      ['preview'],
      'maintainer',
      'apps/web/app/page.tsx'
    );
    expect(output).toContain('deploy=true');
    expect(output).toContain('checks=false');
    expect(authorize(['preview'])).toContain('deploy=false');
    expect(authorize(['preview:checks'])).toContain('deploy=false');
  });
  it('requires a trusted author or an explicit trusted deployment for the worker', () => {
    const file = 'apps/web/app/page.tsx';
    expect(authorize(labels, 'contributor', file)).toContain('deploy=false');
    expect(authorize(labels, 'contributor', file, 'contributor')).toContain(
      'deploy=false'
    );
    const approved = authorize(labels, 'contributor', file, 'maintainer');
    expect(approved).toContain('deploy=true');
    expect(approved).toContain('checks=true');
  });
});
