// The local previews (spec 7.6): the page alone, or the page and the chat on this clone's own local database.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { corpusDir, layout } from '@portfolio/content-tools/layout';
import { describeFunctionEnv, FUNCTION_ENV_PATH, providerKeyName, SyncError, syncFunctionEnv } from '@portfolio/env-tools/sync';
import { portfolioCommand } from '@portfolio/platform-tools/commands';
import { resolveTool } from '@portfolio/platform-tools/run';
import { assertDocker, assertStackPorts, proveStack, stackConfig, type StackConfig } from '../localStack';
import { readModelFile } from '../prices';
import type { ProcessSpec, Running } from '../processes';
import { buildContent } from '../runtime';
import { confirmed, IncompleteError, type Action, type Context, type Flags } from '../step';

/** How long a stopped process gets to clean up before it is killed. */
export const STOP_GRACE_MS = 10_000;
const STOP_COMMAND = 'npm run db:stop';

/** Runs them together until Ctrl+C, another stop signal, or one of them ending; none is left running. */
async function runUntilStopped(ctx: Context, specs: ProcessSpec[]): Promise<void> {
  let signalled: NodeJS.Signals | undefined;
  let wake!: () => void;
  const woken = new Promise<undefined>((resolve) => (wake = () => resolve(undefined)));
  const running: Running[] = [];
  const release = ctx.onSignal((signal) => {
    // a second one means now
    if (signalled) running.forEach((process) => process.kill());
    signalled ??= signal;
    wake();
  });
  let first: { label: string; code: number } | undefined;
  try {
    for (const spec of specs) running.push(ctx.start(spec));
    first = await Promise.race([woken, ...running.map(({ label, done }) => done.then((code) => ({ label, code })))]);
  } finally {
    // on Windows the console gave Ctrl+C to every process on it, and a kill from here would cut their cleanup short
    if (!(ctx.os === 'win32' && signalled === 'SIGINT')) running.forEach((process) => process.stop(signalled ?? 'SIGINT'));
    const force = setTimeout(() => running.forEach((process) => process.kill()), STOP_GRACE_MS);
    await Promise.all(running.map((process) => process.done));
    clearTimeout(force);
    release();
  }
  // Ctrl+C is how a preview ends; anything else has to end this program too
  if (signalled && signalled !== 'SIGINT') ctx.raise(signalled);
  if (first && !signalled) throw new IncompleteError(`The preview ended: the ${first.label} stopped (exit ${first.code}). Its own output above says why.`);
}

/** The web dev server, run with this Node: pnpm is not on a forker's PATH. */
function devServer(ctx: Context, args: string[], supabaseUrl: string): ProcessSpec {
  const dir = join(ctx.root, 'apps', 'web', 'node_modules', '@react-router', 'dev');
  const manifest = join(dir, 'package.json');
  if (!existsSync(manifest)) throw new IncompleteError('The web app\'s packages are not installed: run `npm run setup`.');
  const { bin } = JSON.parse(readFileSync(manifest, 'utf8')) as { bin: Record<string, string> };
  return {
    label: 'web page',
    command: process.execPath,
    args: [join(dir, bin['react-router'] ?? ''), 'dev', ...args, ...(ctx.interactive ? ['--open'] : [])],
    cwd: join(ctx.root, 'apps', 'web'),
    // set even when empty, so .env.local cannot point the page elsewhere; VERCEL would make it read a database
    env: { ...ctx.env, SUPABASE_URL: supabaseUrl, SUPABASE_SERVICE_ROLE_KEY: '', VERCEL: '' },
  };
}

export async function pagePreview(ctx: Context): Promise<void> {
  await buildContent(ctx);
  ctx.log('The page reads data/personal when it exists, else the committed example. The chat is off in this preview.');
  ctx.log('Its address is printed below (the next free port, so a dev server you already run stays). Ctrl+C stops it.');
  // no --port: the dev server takes the next free one itself
  await runUntilStopped(ctx, [devServer(ctx, [], '')]);
}

/** The first local origin the chat function will accept whose port is free; the dev server then has to use exactly it. */
async function localOrigin(ctx: Context): Promise<{ origin: string; host: string; port: number }> {
  // only ALLOWED_ORIGINS is taken from the file
  const allowed = parseEnv(readFileSync(join(ctx.root, '.env.local'), 'utf8'))['ALLOWED_ORIGINS'] ?? '';
  const local = allowed.split(',').flatMap((entry) => {
    const found = /^http:\/\/(localhost|127\.0\.0\.1):(\d{1,5})$/.exec(entry.trim());
    return found ? [{ origin: found[0], host: found[1]!, port: Number(found[2]) }] : [];
  });
  const [first] = local;
  if (!first) throw new IncompleteError('ALLOWED_ORIGINS in .env.local has no local address, so the chat would refuse the preview: add http://localhost:<port> to it (for example http://localhost:5173). Nothing was started.');
  const busy = await Promise.all(local.map((candidate) => ctx.portInUse(candidate.port)));
  const free = local.find((_, index) => !busy[index]);
  if (free) return free;
  throw new IncompleteError(
    `The page port ${first.port} is in use (it may be a dev server of your own, which this never stops), and port ${first.port} is the one the chat accepts. Stop it yourself, or add another local origin to ALLOWED_ORIGINS in .env.local, such as http://localhost:${first.port + 1}, then run this again. Nothing was started.`,
  );
}

/** Refuses, before anything starts, a .env.local the local function env cannot be written from. Names only. */
function assertFunctionEnvPossible(ctx: Context): void {
  try {
    describeFunctionEnv(ctx.root);
  } catch (error) {
    if (!(error instanceof SyncError)) throw error;
    throw new IncompleteError(
      `${error.message}\nThe preview reads .env.local, which is for local development only: ${providerKeyName(ctx.root)} (a key for local use, not your production key), IP_HASH_SALT (any 16 or more random characters) and ALLOWED_ORIGINS=http://localhost:5173. Nothing was started.`,
    );
  }
}

/** The same services as `npm run db:start`, read from there so there is one list. */
function startArgs(root: string): string[] {
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const [tool, ...args] = (scripts['db:start'] ?? '').split(' ');
  if (tool !== 'supabase' || args[0] !== 'start') throw new IncompleteError('The db:start script of package.json is not `supabase start …`. Nothing was started.');
  return args;
}

const NOT_SEEDED = 'Nothing was seeded.';

/** Starts the stack if needed. Returns it only once what answers is shown to be this project's own database. */
async function ownStack(ctx: Context, config: StackConfig): Promise<{ url: string; serviceRoleKey: string }> {
  await assertStackPorts(ctx, config);
  if (!(await ctx.supabase.localStatus())) {
    ctx.log('Starting the local database in Docker. The first time downloads its images and takes several minutes.');
    await ctx.supabase.startLocal(startArgs(ctx.root), ctx.root);
  }
  const local = await ctx.supabase.localStatus();
  if (!local) throw new IncompleteError(`The Supabase CLI does not report the local stack as running. ${NOT_SEEDED}`);
  // ownership of the ports, lsof, the reported address and the database behind it
  await proveStack(ctx, config, local, NOT_SEEDED);
  return local;
}

async function seed(ctx: Context, dbPort: number, prove: () => Promise<void>): Promise<void> {
  // it takes the address and key from `supabase status` itself, proves the database as above, and records the evals as skipped
  const result = await ctx.node(['--import', 'tsx', join(ctx.root, 'supabase', 'functions', 'chat', 'integration', 'seed-local.ts'), '--personal']);
  if (result.code !== 0) {
    // a reset is only ever named for a database still shown to be ours; if it is not, what the seed said is dropped too
    await prove();
    throw new IncompleteError(
      `Adding your corpus to the local database failed:\n${(result.stderr || result.stdout).trim()}\nThis never resets a database. If the local database is behind the migrations, \`npm run db:reset\` rebuilds it, and erases everything in the local database. It uses port ${dbPort}: first check who listens on port ${dbPort} (only this project's Docker containers should), and run it yourself only if you want that.`,
    );
  }
  // its last line points at the manual steps, which this preview does itself
  for (const line of result.stdout.split('\n')) if (line.trim() !== '' && !line.startsWith('Next:')) ctx.log(line);
}

function remind(ctx: Context): void {
  ctx.log(`The local database keeps running after the preview: stop it with \`${STOP_COMMAND}\`.`);
  ctx.log('The local Supabase stack listens on all network interfaces with well-known local keys, so others on your network may reach it: stop it when you are done.');
  ctx.log('Only this preview checks whose database answers: `npm run db:start` and other database commands you run by hand check nothing, so look at what listens on the ports first.');
}

async function chatPreview(ctx: Context, flags: Flags): Promise<void> {
  if (!existsSync(corpusDir(layout(ctx.root).personal))) {
    throw new IncompleteError(`The preview shows and answers from data/personal, which is missing: run \`${portfolioCommand('data')}\` first. Nothing was started.`);
  }
  const { provider } = readModelFile(ctx.root).config.chat;
  ctx.log(`chat questions use your real ${provider} key and cost money`);
  if (!(await confirmed(ctx, flags, 'Start the chat preview? It starts the local database in Docker and adds your corpus to it.', false))) {
    throw new IncompleteError('Nothing was started.');
  }
  await assertDocker(ctx);
  assertFunctionEnvPossible(ctx);
  const page = await localOrigin(ctx);
  await buildContent(ctx);
  const config = stackConfig(ctx.root);
  const local = await ownStack(ctx, config);
  const prove = () => proveStack(ctx, config, local, 'The page and the chat were not started.');
  await seed(ctx, config.db, prove);
  // again: the seed took a while, and from here the page passes chat questions to that address
  await prove();
  // the one writer of the local function env, from .env.local
  const { names } = syncFunctionEnv(ctx.root);
  ctx.log(`Wrote ${FUNCTION_ENV_PATH} (local only) with: ${names.join(', ')}.`);

  const supabase = resolveTool('supabase', ctx.root);
  const serve: ProcessSpec = {
    label: 'chat function',
    command: supabase.command,
    args: [...supabase.prefix, 'functions', 'serve', 'chat', '--env-file', join(ctx.root, FUNCTION_ENV_PATH), '--workdir', ctx.root],
    cwd: ctx.root,
    // nothing exported for a hosted project may reach the local function
    env: Object.fromEntries(Object.entries(ctx.env).filter(([name]) => !name.startsWith('SUPABASE_'))),
  };
  const port = ['--port', String(page.port), '--strictPort', ...(page.host === 'localhost' ? [] : ['--host', page.host])];
  ctx.log(`The page will be at ${page.origin}. Ctrl+C stops the page and the chat function.`);
  remind(ctx);
  try {
    await runUntilStopped(ctx, [serve, devServer(ctx, port, local.url)]);
  } finally {
    remind(ctx);
  }
}

export const previewAction: Action = {
  id: 'preview',
  title: 'Local preview',
  options: { chat: { type: 'boolean' } },
  run: (ctx, flags) => (flags['chat'] === true ? chatPreview(ctx, flags) : pagePreview(ctx)),
};
