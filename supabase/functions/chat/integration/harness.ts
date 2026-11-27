// TEST ONLY (Task 6.4): starts everything the chat integration suite and `pnpm record:sse` need, and always tears it down.
//
//   local Supabase (Docker) -> db reset -> fixture corpus seeded + activated -> Claude test model config -> fake Anthropic ->
//   temp env file (os.tmpdir, mode 0600, outside the repo) -> `supabase functions serve chat --env-file <it>` ->
//   two bridge containers (bridge.ts) -> ready.
//
// Plain Node, other packages only by relative path (runs under Vitest and under `node --import tsx`). Secrets (the local
// service key, the random salt, the fake API key) live in memory and in the 0600 temp file only: never printed or quoted.
// Every child process gets a scrubbed environment (proc.ts) and a timeout. Resources are recorded in a `Rig` the moment they
// exist, so `stopActiveHarness()` (afterAll), SIGINT/SIGTERM and a failed start all clean up exactly what is there.
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dockerNames, functionBridgeArgs, hostRoute, modelBridgeArgs, publishedUrl } from './bridge.ts';
import { startFakeAnthropic } from './fakeAnthropic.ts';
import type { FakeAnthropic } from './fakeAnthropic.ts';
import { useClaudeModel } from './fixtureModel.ts';
import { killGroup as killGroupNow, killInFlight, runCommand, scrubbedEnv } from './proc.ts';
import { assertLocalSupabaseUrl, seedFixtureCorpus } from './seed.ts';
import { createTeardown, installSignalCleanup } from './teardown.ts';
import type { Rig } from './teardown.ts';

export const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
export const ALLOWED_ORIGIN = 'http://localhost:5173';
const SUPABASE_BIN = join(REPO_ROOT, 'node_modules/.bin/supabase');
// Explicit for every Supabase CLI call: it must never search upward for another project.
const WORKDIR = ['--workdir', REPO_ROOT];
// The CLI's default output format depends on the environment (agent shell: JSON, terminal: table), so ask for JSON explicitly.
const JSON_OUT = ['--output-format', 'json'];

/** Per-command timeouts (ms). `db:start` and `functions serve` pull their Docker images on a first run. */
const TIMEOUTS = { command: 180_000, stackStart: 600_000, query: 60_000, status: 30_000 } as const;
/** The longest a whole `startHarness` can take (every step at its limit, plus the readiness wait). Hook timeouts must cover it. */
export const WORST_CASE_START_MS = TIMEOUTS.status * 2 + TIMEOUTS.stackStart + TIMEOUTS.command + 120_000 + 2 * 150_000; // two readiness waits

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Polls `check` until it returns a truthy value (no fixed sleeps in tests). */
export async function waitFor<T>(what: string, check: () => Promise<T | false | null | undefined> | T | false | null | undefined, timeoutMs = 15_000, everyMs = 100): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

// ---------------------------------------------------------------------------------------------------------- processes
const run = (command: string, args: string[], timeoutMs: number = TIMEOUTS.command) => runCommand(command, args, { cwd: REPO_ROOT, timeoutMs });

async function docker(args: string[]): Promise<string> {
  const result = await run('docker', args, TIMEOUTS.command);
  if (result.code !== 0) throw new Error(`docker ${args[0]} failed (exit ${result.code}): ${scrub(result.stderr).slice(-400)}`);
  return result.stdout;
}

function projectDockerNames() {
  const projectId = /^project_id *= *"([\w-]+)"/m.exec(readFileSync(join(REPO_ROOT, 'supabase/config.toml'), 'utf8'))?.[1];
  if (projectId === undefined) throw new Error('supabase/config.toml has no project_id');
  return dockerNames(projectId);
}

/** Local keys and JWTs look like this; anything echoed from a child process goes through here first. */
function scrub(text: string): string {
  return text.replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<jwt>').replace(/sb_(secret|publishable)_[\w-]+/g, '<key>');
}

function jsonFrom(text: string): Record<string, unknown> {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('expected JSON on stdout');
  return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
}

// ------------------------------------------------------------------------------------------------------------ database
/** A terminal (not an agent shell) prints the rows as a bare JSON array instead of the `boundary` envelope. */
export function rowsArray<T>(stdout: string): T[] {
  const start = /^\[/m.exec(stdout);
  const end = stdout.lastIndexOf(']');
  if (start === null || end < start.index) return [];
  return JSON.parse(stdout.slice(start.index, end + 1)) as T[];
}

/** Runs SQL as the database owner on the LOCAL stack (`supabase db query`, local by default) and returns the rows. TEST ONLY. */
export async function sql<T = Record<string, unknown>>(query: string): Promise<T[]> {
  const result = await run(SUPABASE_BIN, ['db', 'query', '-o', 'json', ...WORKDIR, query], TIMEOUTS.query);
  if (result.code !== 0) throw new Error(`db query failed (exit ${result.code}): ${scrub(result.stderr || result.stdout).slice(-400)}`);
  const match = /\{\s*"boundary"/.exec(result.stdout);
  if (match === null) return rowsArray<T>(result.stdout);
  const parsed = jsonFrom(result.stdout.slice(match.index)) as { rows?: T[] };
  return parsed.rows ?? [];
}

// --------------------------------------------------------------------------------------------------------------- stack
export type Harness = {
  /** `http://127.0.0.1:<port>`: the local Supabase API. */
  apiUrl: string;
  /** The served function, reached past Kong (bridge.ts). */
  functionUrl: string;
  fake: FakeAnthropic;
  versionId: string;
  /** Stops the function, the fake server, deletes the temp env file and stops the stack when this harness started it. Safe to call twice. */
  stop(): Promise<void>;
};

const stackStatus = () => run(SUPABASE_BIN, ['status', ...JSON_OUT, ...WORKDIR], TIMEOUTS.status);

export async function stackRunning(): Promise<boolean> {
  // exit 1 when the stack's containers are not there
  const result = await stackStatus();
  if (result.code !== 0) return false;
  try {
    return typeof jsonFrom(result.stdout)['API_URL'] === 'string';
  } catch {
    return false;
  }
}

export async function stackEnv(): Promise<{ apiUrl: string; serviceKey: string }> {
  const result = await stackStatus();
  if (result.code !== 0) throw new Error('supabase status failed: is the local stack running?');
  const env = jsonFrom(result.stdout);
  const apiUrl = env['API_URL'];
  const serviceKey = env['SERVICE_ROLE_KEY'];
  if (typeof apiUrl !== 'string' || typeof serviceKey !== 'string') throw new Error('supabase status did not report API_URL and SERVICE_ROLE_KEY');
  return { apiUrl, serviceKey };
}

/** SIGINT the whole process group (the CLI stops the function service on SIGINT), then SIGKILL if it lingers. */
async function killServe(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  killGroupNow(child, 'SIGINT');
  await Promise.race([exited, sleep(10_000)]);
  if (child.exitCode === null && child.signalCode === null) {
    killGroupNow(child, 'SIGKILL');
    await Promise.race([exited, sleep(3_000)]);
  }
}

type StartOptions = {
  /** Seconds to wait for the function to answer. Default 150 (the first start downloads/compiles). */
  readyTimeoutSec?: number;
  log?: (line: string) => void;
};

/** The teardown of the harness that is starting or running (at most one at a time). `afterAll` calls `stopActiveHarness`. */
let activeTeardown: (() => Promise<void>) | undefined;

/** Stops whatever the current (possibly half-started) harness has created. Safe when there is none, and safe to call twice. */
export async function stopActiveHarness(): Promise<void> {
  await activeTeardown?.();
}

/** Starts the whole rig. On any failure everything already started is stopped before the error is rethrown. */
export async function startHarness(options: StartOptions = {}): Promise<Harness> {
  if (activeTeardown !== undefined) throw new Error('a harness is already running in this process');
  const log = options.log ?? (() => undefined);
  const names = projectDockerNames();
  const rig: Rig = { startedStack: false, cancelled: false };
  const output: string[] = [];

  const teardown = createTeardown(rig, {
    killInFlight,
    killServe: (serve) => killServe(serve as ChildProcess),
    removeDir: (dir) => rmSync(dir, { recursive: true, force: true }),
    removeContainers: async (containers) => void (await run('docker', ['rm', '--force', ...containers])),
    stopStack: async () => {
      log('resetting and stopping the local stack (this run started it)');
      await run('pnpm', ['--silent', 'db:reset', ...WORKDIR]).catch(() => undefined);
      await run('pnpm', ['--silent', 'db:stop', ...WORKDIR]).catch(() => undefined);
    },
  });
  activeTeardown = teardown;
  const uninstallSignals = installSignalCleanup(teardown);
  // Last resort (a normal exit with something still alive): synchronous only.
  const onExit = () => {
    killInFlight();
    if (rig.bridges !== undefined) spawnSync('docker', ['rm', '--force', ...rig.bridges], { stdio: 'ignore', timeout: 10_000 });
    if (rig.serve?.pid !== undefined) killGroupNow(rig.serve as ChildProcess, 'SIGKILL');
    if (rig.envDir !== undefined) rmSync(rig.envDir, { recursive: true, force: true });
    // last: if it threw, the temp env file is gone already
    rig.restoreModel?.();
  };
  process.once('exit', onExit);
  const stop = async (): Promise<void> => {
    await teardown();
    uninstallSignals();
    process.removeListener('exit', onExit);
    if (activeTeardown === teardown) activeTeardown = undefined;
  };
  /** A teardown may have started while we awaited (afterAll after a hook timeout, a signal): stop creating things. */
  const live = () => {
    if (rig.cancelled) throw new Error('the harness was stopped while it was starting');
  };

  try {
    // 1. Stack. `db:stop` at the end only when we are the ones who started it.
    const alreadyRunning = await stackRunning();
    live();
    if (!alreadyRunning) {
      rig.startedStack = true; // before the command: a half-started stack must still be stopped
      log('starting the local stack');
      const started = await run('pnpm', ['--silent', 'db:start', ...WORKDIR], TIMEOUTS.stackStart);
      live();
      if (started.code !== 0) throw new Error(`pnpm db:start failed (exit ${started.code}): ${scrub(started.stderr).slice(-400)}`);
    }
    log('resetting the database');
    const reset = await run('pnpm', ['--silent', 'db:reset', ...WORKDIR]);
    live();
    if (reset.code !== 0) throw new Error(`pnpm db:reset failed (exit ${reset.code}): ${scrub(reset.stderr).slice(-400)}`);

    // 2. Fixture corpus, active. The seed refuses anything but a loopback URL.
    const { apiUrl, serviceKey } = await stackEnv();
    live();
    assertLocalSupabaseUrl(apiUrl);
    log('seeding the fixture corpus');
    const { versionId } = await seedFixtureCorpus({ apiUrl, serviceKey, repoRoot: REPO_ROOT, corpusDir: 'data/example/corpus' });
    live();

    // 3. The function's model config, then the fake Anthropic and the env file (os.tmpdir, 0600, never inside the repo).
    // nothing below runs a script with a content:build pre-hook, which would put the clone's own config back
    rig.restoreModel = useClaudeModel(REPO_ROOT);
    const route = hostRoute(process.platform, await docker(['network', 'inspect', '--format', '{{(index .IPAM.Config 0).Gateway}}', names.network]));
    const fake = await startFakeAnthropic({ host: route.bind });
    rig.fake = fake;
    live();
    const envDir = mkdtempSync(join(tmpdir(), 'chat-it-'));
    rig.envDir = envDir;
    const envFile = join(envDir, 'chat.env');
    // SUPABASE_* is not listed: `functions serve` supplies the URL and keys itself and skips such names in --env-file.
    const lines = [
      `IP_HASH_SALT=${randomBytes(24).toString('hex')}`,
      `ALLOWED_ORIGINS=${ALLOWED_ORIGIN}`,
      'ANTHROPIC_API_KEY=sk-ant-fake',
      // the function container's own loopback, which the model bridge forwards to the fake
      `ANTHROPIC_BASE_URL=http://127.0.0.1:${fake.port}`,
    ];
    writeFileSync(envFile, `${lines.join('\n')}\n`, { mode: 0o600 });
    chmodSync(envFile, 0o600);

    // 4. The function, in its own process group so one signal stops the CLI and whatever it spawned.
    log('serving the chat function');
    const serve = spawn('pnpm', ['--silent', 'supabase', 'functions', 'serve', 'chat', '--env-file', envFile, ...WORKDIR], {
      cwd: REPO_ROOT,
      env: scrubbedEnv(),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    rig.serve = serve;
    const collect = (chunk: Buffer) => {
      output.push(...chunk.toString('utf8').split('\n').filter(Boolean));
      if (output.length > 200) output.splice(0, output.length - 200);
    };
    serve.stdout.on('data', collect);
    serve.stderr.on('data', collect);
    let serveExit: number | null | undefined;
    serve.once('exit', (code) => (serveExit = code));

    const alive = () => {
      live();
      if (serveExit !== undefined) throw new Error(`functions serve exited early (code ${serveExit})`);
    };
    const readyTimeoutMs = (options.readyTimeoutSec ?? 150) * 1000;

    // 5. The bridges. The CLI prints this once its container is up (a leftover from a killed run is replaced by then).
    await waitFor('functions serve to start its container', () => (alive(), output.some((line) => line.includes('Serving functions on'))), readyTimeoutMs, 200);
    await run('docker', ['rm', '--force', names.modelBridge, names.functionBridge]); // leftovers of a killed run
    live();
    const image = (await docker(['inspect', '--format', '{{.Config.Image}}', names.gateway])).trim();
    rig.bridges = [names.modelBridge, names.functionBridge]; // before the commands: a half-started bridge must still be removed
    await docker(modelBridgeArgs(names, { image, port: fake.port, host: route.target }));
    live();
    await docker(functionBridgeArgs(names, { image }));
    const functionUrl = publishedUrl(await docker(['port', names.functionBridge, '9000']));

    await waitFor(
      'the chat function to answer',
      async () => {
        alive();
        try {
          const response = await fetch(functionUrl, {
            method: 'POST',
            headers: { origin: ALLOWED_ORIGIN, 'content-type': 'application/json', 'cf-connecting-ip': '127.0.0.1' },
            body: JSON.stringify({ sessionId: randomUUID(), message: '   ' }),
            signal: AbortSignal.timeout(5_000),
          });
          return response.status === 200 && (await response.text()).includes('"empty"');
        } catch {
          return false;
        }
      },
      readyTimeoutMs,
      500,
    );
    log('ready');
    return { apiUrl, functionUrl, fake, versionId, stop };
  } catch (error) {
    const tail = scrub(output.slice(-25).join('\n'));
    await stop();
    if (tail !== '') (error as Error).message += `\n--- last functions serve output ---\n${tail}`;
    throw error;
  }
}

// ------------------------------------------------------------------------------------------------------------- client
export const randomIp = (): string => `10.${1 + Math.floor(Math.random() * 253)}.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 253)}`;

export type ChatRequestOptions = {
  sessionId?: string;
  message?: string;
  ip?: string | null;
  origin?: string | null;
  method?: string;
  body?: string;
  signal?: AbortSignal;
};

/** A request to the function. `ip: null` / `origin: null` leave the header out. */
export function chatFetch(functionUrl: string, o: ChatRequestOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const origin = o.origin === undefined ? ALLOWED_ORIGIN : o.origin;
  const ip = o.ip === undefined ? randomIp() : o.ip;
  if (origin !== null) headers['origin'] = origin;
  if (ip !== null) headers['cf-connecting-ip'] = ip;
  const method = o.method ?? 'POST';
  const init: RequestInit = { method, headers };
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    init.body = o.body ?? JSON.stringify({ sessionId: o.sessionId ?? randomUUID(), message: o.message ?? 'What was Alex role at Acme?' });
  }
  if (o.signal !== undefined) init.signal = o.signal;
  return fetch(functionUrl, init);
}

/** The `data:` frames of an SSE body as parsed JSON, in order; `: ping` comments are skipped. */
export function parseSse(raw: string): unknown[] {
  return raw
    .split('\n\n')
    .map((block) => block.split('\n').find((line) => line.startsWith('data: ')))
    .filter((line): line is string => line !== undefined)
    .map((line) => JSON.parse(line.slice('data: '.length)) as unknown);
}

/** The body's frames exactly as sent (`data: ...\n\n`, without heartbeat comments). Used by the recorder. */
export function dataFrames(raw: string): string {
  return raw
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => `${block}\n\n`)
    .join('');
}
