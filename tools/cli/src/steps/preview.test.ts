// The local previews. Docker, the ports, the Supabase CLI and every long-running process are fakes: nothing is started.
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { workspaceRoot, type Runner } from '@portfolio/platform-tools/run';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stackConfig } from '../localStack';
import type { ProcessSpec, Running } from '../processes';
import { IncompleteError, MissingFlagError } from '../step';
import { failed, fakeContext, MODEL_YAML, ok, removeTempRoots, SUPABASE_TOML, tempRoot, type FakeOptions } from '../testkit';
import { previewAction, STOP_GRACE_MS } from './preview';

afterEach(() => {
  vi.useRealTimers();
  removeTempRoots();
});

const REPO = workspaceRoot();
const LOCAL = { API_URL: 'http://127.0.0.1:55321', SERVICE_ROLE_KEY: 'sb_secret_SENTINELlocal' };
const ENV_LOCAL = 'ANTHROPIC_API_KEY=sk-ant-SENTINELdev\nIP_HASH_SALT=SENTINELsalt-0123456789\nALLOWED_ORIGINS=http://localhost:5173\nSUPABASE_URL=http://127.0.0.1:54321\n';
const OWN = ['supabase_kong_portfolio\t0.0.0.0:55321->8000/tcp, [::]:55321->8000/tcp', 'supabase_db_portfolio\t0.0.0.0:55322->5432/tcp'];

/** A clone with what the previews read: fixture configs, package.json, a dev .env.local and the two launchers. */
function clone(envLocal: string | null = ENV_LOCAL): string {
  const root = tempRoot();
  const copy = (path: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(join(REPO, path), join(root, path));
  };
  copy('package.json');
  for (const [path, text] of [['supabase/config.toml', SUPABASE_TOML], ['content/assistant/model.yaml', MODEL_YAML]] as const) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  cpSync(join(REPO, 'data/example/corpus'), join(root, 'data/personal/corpus'), { recursive: true });
  for (const [dir, name] of [['node_modules/supabase', 'supabase'], ['apps/web/node_modules/@react-router/dev', 'react-router']] as const) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'package.json'), JSON.stringify({ bin: { [name]: 'bin.js' } }));
  }
  if (envLocal !== null) writeFileSync(join(root, '.env.local'), envLocal);
  return root;
}

type Machine = {
  /** The stack's containers run before the preview starts. */
  running?: boolean;
  /** `docker ps` lines of containers that are not this project's. */
  others?: string[];
  /** Ports something answers on, besides what the containers publish. */
  taken?: number[];
  daemonDown?: boolean;
  noDocker?: boolean;
  seedFails?: string;
  /** What `supabase status` reports once running. */
  apiUrl?: string;
  /** `supabase start` succeeds but this port ends up published by someone else. */
  startLeavesForeign?: boolean;
  /** What happens once every process of the preview has started. */
  then?: 'SIGINT' | 'SIGTERM' | { exit: string; code: number } | 'nothing';
  ignoresStop?: string[];
  os?: NodeJS.Platform;
  /** How many processes this preview starts. */
  processes?: number;
  /** From then on, what answers the API address is another database, although only this project's containers publish. */
  anotherAnswers?: 'always' | 'after the seed';
  /** What lsof shows besides Docker, given what has happened so far. */
  nativeListeners?: (events: string[]) => Array<{ port: number; command: string }>;
  lsofMissing?: boolean;
};

function machine(options: Machine & FakeOptions = {}) {
  const { running = false, others = [], taken = [], daemonDown, noDocker, seedFails, apiUrl, startLeavesForeign, then = 'SIGINT', ignoresStop = [], processes = 2, anotherAnswers, nativeListeners, lsofMissing, ...rest } = options;
  /** Everything that did or would change something, in order. */
  const events: string[] = [];
  /** Draft notes in this project's own database container. */
  const ourNotes = new Set<string>();
  const requests: string[] = [];
  const foreign = () => anotherAnswers === 'always' || (anotherAnswers === 'after the seed' && events.some((e) => e.startsWith('seed')));
  const specs: ProcessSpec[] = [];
  const stops: string[] = [];
  const raised: string[] = [];
  let up = running;
  let handler: ((signal: NodeJS.Signals) => void) | undefined;
  let listening = 0;
  const exits = new Map<string, (code: number) => void>();

  const run: Runner = async (tool, args) => {
    if (tool !== 'supabase') throw new Error(`unexpected tool ${tool}`);
    if (args[0] === 'status') return up ? { ...ok, stdout: JSON.stringify({ ...LOCAL, ...(apiUrl && { API_URL: apiUrl }) }) } : failed('no containers');
    if (args[0] === 'start') {
      events.push(`supabase ${args.join(' ')}`);
      up = true;
      return { ...ok, stdout: 'secret: sb_secret_SENTINELstart' };
    }
    throw new Error(`unexpected supabase ${args.join(' ')}`);
  };
  const containers = () => [...others, ...(up ? (startLeavesForeign && !running ? ['other_db\t0.0.0.0:55321->5432/tcp'] : OWN) : [])];

  const result = fakeContext({
    root: rest.root ?? clone(),
    run,
    os: rest.os ?? 'darwin',
    probe: (name) => (name === 'docker' ? (noDocker ? null : 'Docker version 28.0.0') : 'v26.13.0'),
    docker: async (args) => {
      if (args[0] === 'exec' && args[3] === 'supabase_db_portfolio') {
        if (!up) return failed('Error: No such container');
        const sql = args.at(-1)!;
        const note = /'([^']+)'/.exec(sql)![1]!;
        if (sql.startsWith('insert')) {
          events.push('identity check');
          ourNotes.add(note);
        } else ourNotes.delete(note);
        return ok;
      }
      if (args[0] !== 'ps') throw new Error(`unexpected docker ${args.join(' ')}`);
      return daemonDown ? failed('Cannot connect to the Docker daemon') : { ...ok, stdout: `${containers().join('\n')}\n` };
    },
    fetch: (async (url: string) => {
      requests.push(String(url));
      return Response.json(foreign() ? [] : [...ourNotes].map((note) => ({ note })));
    }) as typeof fetch,
    listeners: async (ports) => {
      if (lsofMissing) throw new Error('could not run lsof: not found (is it installed?)');
      const published = ports.filter((port) => containers().some((line) => line.includes(`:${port}->`))).map((port) => ({ port, command: 'com.docker.backend' }));
      return [...published, ...(nativeListeners?.(events) ?? [])];
    },
    portInUse: async (port) => taken.includes(port) || containers().some((line) => line.includes(`:${port}->`)),
    node: async (args) => {
      const script = args.find((arg) => arg.endsWith('.ts')) ?? '';
      if (script.endsWith('seed-local.ts')) {
        events.push(`seed ${args.at(-1)}`);
        return seedFails ? failed(seedFails) : { ...ok, stdout: 'Seeded your corpus and activated version v1 (evals recorded as skipped).\nNext: serve the function with a real key\n' };
      }
      events.push('content build');
      return ok;
    },
    onSignal: (given) => {
      handler = given;
      listening++;
      return () => void listening--;
    },
    raise: (signal) => void raised.push(signal),
    start: (spec) => {
      events.push(`start ${spec.label}`);
      specs.push(spec);
      let settle!: (code: number) => void;
      const done = new Promise<number>((resolve) => (settle = resolve));
      exits.set(spec.label, settle);
      const last = processes;
      if (specs.length === last && then !== 'nothing') {
        queueMicrotask(() => (typeof then === 'string' ? handler!(then) : exits.get(then.exit)!(then.code)));
      }
      const running_: Running = {
        label: spec.label,
        done,
        stop: (signal) => {
          stops.push(`${spec.label} ${signal}`);
          if (!ignoresStop.includes(spec.label)) settle(0);
        },
        kill: () => {
          stops.push(`${spec.label} killed`);
          settle(137);
        },
      };
      return running_;
    },
    ...rest,
  } as FakeOptions);
  const envFile = () => join(result.ctx.root, 'supabase/functions/.env');
  return { ...result, events, specs, stops, raised, requests, ourNotes, envFile, listening: () => listening, signal: (s: NodeJS.Signals) => handler!(s), exits };
}


const chat = (result: ReturnType<typeof machine>, flags = {}) => previewAction.run(result.ctx, { chat: true, yes: true, ...flags }).then(() => undefined, (e: unknown) => e as Error);
/** Nothing was started, seeded or written. */
const untouched = (result: ReturnType<typeof machine>) => {
  expect(result.events.filter((e) => e !== 'content build')).toEqual([]);
  expect(existsSync(result.envFile())).toBe(false);
};
const noSecretShown = (result: ReturnType<typeof machine>, error?: Error) => expect(`${result.output()}\n${error?.message ?? ''}\n${JSON.stringify(result.asked)}`).not.toContain('SENTINEL');

describe('chat preview: Docker', () => {
  it('chat preview refuses without docker and says why', async () => {
    const result = machine({ noDocker: true });
    const error = await chat(result);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toMatch(/needs Docker.*not installed.*https:\/\/docs\.docker\.com/is);
    untouched(result);
  });

  it('refuses when Docker is installed but not running', async () => {
    const result = machine({ daemonDown: true });
    const error = await chat(result);
    expect(error?.message).toMatch(/Docker is installed but.*not running/is);
    untouched(result);
  });

  it('never installs Docker', async () => {
    const result = machine({ noDocker: true, interactive: true, answers: [true] });
    // the fake installer throws on any call
    expect(await previewAction.run(result.ctx, { chat: true }).catch((e: Error) => e.message)).toMatch(/needs Docker/);
  });
});

describe('chat preview: the warning', () => {
  it('says that chat questions cost money before it asks, with No as the default', async () => {
    const result = machine({ answers: [false] });
    const error = await previewAction.run(result.ctx, { chat: true }).catch((e: Error) => e);
    expect(result.output()).toContain('chat questions use your real anthropic key and cost money');
    expect(result.asked.map((a) => [a.kind, a.initial])).toEqual([['confirm', false]]);
    expect(error).toBeInstanceOf(IncompleteError);
    untouched(result);
  });

  it('without a terminal needs --yes', async () => {
    const result = machine({ interactive: false });
    expect(await previewAction.run(result.ctx, { chat: true }).catch((e: unknown) => e)).toBeInstanceOf(MissingFlagError);
    untouched(result);
  });
});

// another project's database can answer on these ports
describe('chat preview: the ports', () => {
  it.each([55321, 55322, 55320])('refuses before anything when port %i is taken and the stack is not running', async (port) => {
    const result = machine({ taken: [port] });
    const error = await chat(result);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toMatch(new RegExp(`port ${port}.*not this project's`, 'is'));
    expect(error?.message).toMatch(/nothing was started/i);
    untouched(result);
  });

  it('refuses when another container publishes one of the ports, and names it', async () => {
    const result = machine({ others: ['supabase_db_other_app\t0.0.0.0:55322->5432/tcp'] });
    const error = await chat(result);
    expect(error?.message).toContain('supabase_db_other_app');
    untouched(result);
  });

  // a project called my_portfolio ends in the same word
  it('does not take a container that only ends like ours for ours', async () => {
    const result = machine({ others: ['supabase_db_my_portfolio\t0.0.0.0:55322->5432/tcp'] });
    expect(await chat(result)).toBeInstanceOf(IncompleteError);
    untouched(result);
  });

  it('another project on its own ports is no obstacle', async () => {
    const result = machine({ others: ['supabase_db_other_app\t0.0.0.0:54322->5432/tcp'], taken: [54321, 54322, 54323] });
    expect(await chat(result)).toBeUndefined();
  });

  it('uses a stack of this project that is already running, without starting it again', async () => {
    const result = machine({ running: true });
    expect(await chat(result)).toBeUndefined();
    expect(result.events.filter((e) => e.startsWith('supabase start'))).toEqual([]);
    expect(result.events).toContain('seed --personal');
  });

  it('seeds nothing when, after the start, the port is not ours', async () => {
    const result = machine({ startLeavesForeign: true });
    expect((await chat(result))?.message).toMatch(/not this project's/);
    expect(result.events.filter((e) => e.startsWith('seed'))).toEqual([]);
    expect(existsSync(result.envFile())).toBe(false);
  });

  it('seeds nothing when the CLI reports another address than the configured one', async () => {
    const result = machine({ running: true, apiUrl: 'http://127.0.0.1:54321' });
    expect((await chat(result))?.message).toMatch(/54321.*55321/s);
    expect(result.events.filter((e) => e.startsWith('seed'))).toEqual([]);
  });
});

// containers publishing a port say nothing about who answers 127.0.0.1 on it
describe('chat preview: who really answers', () => {
  const seeds = (result: ReturnType<typeof machine>) => result.events.filter((e) => e.startsWith('seed'));
  const noReset = (result: ReturnType<typeof machine>, error?: Error) => expect(`${result.output()}\n${error?.message ?? ''}`).not.toMatch(/db:reset|db reset/);

  it.each(['darwin', 'win32'] as const)('own containers running, another process answers (%s): nothing is seeded, served or suggested', async (os) => {
    const result = machine({ running: true, anotherAnswers: 'always', os });
    const error = await chat(result);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(error?.message).toMatch(/could not be shown to be this project's own database/);
    expect(seeds(result)).toEqual([]);
    expect(result.specs).toEqual([]);
    expect(existsSync(result.envFile())).toBe(false);
    // the address the writes would use, and no other
    expect(result.requests.every((url) => url.startsWith('http://127.0.0.1:55321/'))).toBe(true);
    noReset(result, error);
    noSecretShown(result, error);
  });

  it.each([55321, 55322])('refuses when lsof shows a program that is not Docker on port %i behind the containers', async (port) => {
    const result = machine({ running: true, nativeListeners: () => [{ port, command: 'postgres' }] });
    const error = await chat(result);
    expect(error?.message).toContain(`port ${port} (postgres)`);
    expect(seeds(result)).toEqual([]);
    expect(result.events).toEqual(['content build']);
    noReset(result, error);
  });

  it('refuses before `supabase start`, which applies migrations, when lsof shows such a program', async () => {
    const result = machine({ nativeListeners: () => [{ port: 55322, command: 'postgres' }] });
    await chat(result);
    expect(result.events).toEqual(['content build']);
  });

  it('seeds nothing when such a program appears during a slow first start', async () => {
    const result = machine({ nativeListeners: (events) => (events.some((e) => e.startsWith('supabase start')) ? [{ port: 55321, command: 'supabase' }] : []) });
    expect((await chat(result))?.message).toContain('port 55321 (supabase)');
    expect(seeds(result)).toEqual([]);
  });

  it('starts no page proxy when another database answers after the seed', async () => {
    const result = machine({ anotherAnswers: 'after the seed' });
    const error = await chat(result);
    expect(error?.message).toMatch(/could not be shown/);
    expect(result.specs).toEqual([]);
    noReset(result, error);
  });

  it('a failed seed names no reset unless the database is still shown to be this project\'s, and drops what the seed said', async () => {
    const result = machine({ seedFails: 'could not read corpus_versions: is it migrated? Try `pnpm db:reset`.', anotherAnswers: 'after the seed' });
    const error = await chat(result);
    expect(error?.message).toMatch(/could not be shown/);
    noReset(result, error);
  });

  it('refuses on macOS and Linux when lsof cannot be run', async () => {
    const result = machine({ lsofMissing: true });
    expect((await chat(result))?.message).toMatch(/install lsof/);
    expect(seeds(result)).toEqual([]);
  });

  it('on Windows, which has no lsof, still proves the database before it seeds', async () => {
    const result = machine({ lsofMissing: true, os: 'win32', then: 'nothing' });
    const ending = chat(result);
    await vi.waitFor(() => expect(result.specs).toHaveLength(2));
    expect(result.events.indexOf('identity check')).toBeLessThan(result.events.indexOf('seed --personal'));
    for (const finish of result.exits.values()) finish(0);
    await ending;
  });

  it('looks at the ports at the same time: one slow refusal after another takes too long on Windows', async () => {
    let now = 0;
    let most = 0;
    const result = machine({ noDocker: false });
    result.ctx.portInUse = async () => {
      most = Math.max(most, ++now);
      await new Promise((done) => setTimeout(done, 5));
      now--;
      return false;
    };
    await chat(result);
    expect(most).toBeGreaterThan(3);
  });
});

describe('chat preview: what it does', () => {
  it('starts, seeds, writes the local function env, then serves the function and the page', async () => {
    const result = machine();
    expect(await chat(result)).toBeUndefined();
    const excluded = (JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts['db:start']!.split(' ').at(-1);
    expect(result.events).toEqual([
      'content build',
      `supabase start -x ${excluded} --workdir ${result.ctx.root}`,
      'identity check',
      'seed --personal',
      // again before the page starts passing chat questions on
      'identity check',
      'start chat function',
      'start web page',
    ]);
    expect(result.ourNotes.size).toBe(0);
    // the env file is the one env:sync writes: the three function secrets of .env.local and nothing else
    const written = readFileSync(result.envFile(), 'utf8');
    expect(written.match(/^[A-Z_]+(?==)/gm)).toEqual(['ANTHROPIC_API_KEY', 'IP_HASH_SALT', 'ALLOWED_ORIGINS']);
    const [serve, page] = result.specs;
    expect(serve!.command).toBe(process.execPath);
    expect(serve!.args.slice(1)).toEqual(['functions', 'serve', 'chat', '--env-file', result.envFile(), '--workdir', result.ctx.root]);
    expect(page!.command).toBe(process.execPath);
    expect(page!.args.slice(1)).toEqual(['dev', '--port', '5173', '--strictPort', '--open']);
    expect(page!.cwd).toBe(join(result.ctx.root, 'apps/web'));
    noSecretShown(result);
  });

  // .env.local may point at a hosted project or at another local stack
  it('points the page at the local stack only, whatever .env.local or the shell says', async () => {
    const result = machine({ env: { SUPABASE_URL: 'https://hosted.supabase.co', VERCEL: '1', SUPABASE_SERVICE_ROLE_KEY: 'hosted' } });
    await chat(result);
    const page = result.specs[1]!;
    expect(page.env['SUPABASE_URL']).toBe('http://127.0.0.1:55321');
    expect(page.env['SUPABASE_SERVICE_ROLE_KEY']).toBe('');
    // a deploy build would read the database
    expect(page.env['VERCEL']).toBe('');
    expect(Object.keys(result.specs[0]!.env).filter((name) => name.startsWith('SUPABASE_'))).toEqual([]);
  });

  it('never resets a database', async () => {
    const result = machine();
    await chat(result);
    expect(JSON.stringify([result.events, result.specs.map((s) => s.args)])).not.toMatch(/reset/);
  });

  it('a failed seed stops there and leaves the reset to the user, saying it erases', async () => {
    const result = machine({ seedFails: 'seed failed: column eval_mode does not exist' });
    const error = await chat(result);
    expect(error?.message).toContain('column eval_mode does not exist');
    expect(error?.message).toMatch(/never resets.*npm run db:reset.*erases/is);
    // the reset goes through the database port, which the proof of the API does not speak for
    expect(error?.message).toContain(`first check who listens on port ${stackConfig(result.ctx.root).db}`);
    expect(result.specs).toEqual([]);
  });

  it('leaves the stop command, and says the local stack listens on every interface', async () => {
    const result = machine();
    await chat(result);
    expect(result.output()).toContain('npm run db:stop');
    expect(result.output()).toMatch(/all network interfaces/);
    expect(result.output()).toMatch(/only this preview checks.*database commands you run by hand check nothing/i);
    expect(result.output()).toContain('http://localhost:5173');
    expect(result.output()).not.toMatch(/Next: serve the function/);
  });

  it('refuses before starting when .env.local lacks what the function needs', async () => {
    const result = machine({ root: clone('IP_HASH_SALT=SENTINELsalt-0123456789\n') });
    const error = await chat(result);
    expect(error?.message).toMatch(/ANTHROPIC_API_KEY, ALLOWED_ORIGINS/);
    expect(error?.message).toMatch(/\.env\.local.*not your production key/is);
    untouched(result);
    noSecretShown(result, error);
  });

  it('refuses with no .env.local at all', async () => {
    const result = machine({ root: clone(null) });
    expect((await chat(result))?.message).toMatch(/\.env\.local not found/);
    untouched(result);
  });

  it('needs data/personal', async () => {
    const root = clone();
    rmSync(join(root, 'data/personal'), { recursive: true });
    const result = machine({ root });
    expect((await chat(result))?.message).toMatch(/data\/personal.*npm run portfolio -- data/s);
    untouched(result);
  });

  // the owner may have a dev server there: it is never stopped, and the page may not move without the function knowing
  it('refuses a busy page port, and suggests another origin', async () => {
    const result = machine({ taken: [5173] });
    const error = await chat(result);
    expect(error?.message).toMatch(/port 5173 is in use.*ALLOWED_ORIGINS.*http:\/\/localhost:5174/s);
    untouched(result);
  });

  it('takes the first free local origin of ALLOWED_ORIGINS', async () => {
    const result = machine({ root: clone(ENV_LOCAL.replace('http://localhost:5173', 'https://x.example,http://localhost:5173,http://localhost:5199')), taken: [5173] });
    expect(await chat(result)).toBeUndefined();
    expect(result.specs[1]!.args.slice(1)).toEqual(['dev', '--port', '5199', '--strictPort', '--open']);
  });

  it('refuses when ALLOWED_ORIGINS names no local address', async () => {
    const result = machine({ root: clone(ENV_LOCAL.replace('http://localhost:5173', 'https://x.example')) });
    expect((await chat(result))?.message).toMatch(/ALLOWED_ORIGINS.*http:\/\/localhost:<port>/s);
    untouched(result);
  });
});

describe('a preview ends cleanly', () => {
  it('Ctrl+C stops both processes with the same signal, releases the signals and returns', async () => {
    const result = machine({ then: 'SIGINT' });
    expect(await chat(result)).toBeUndefined();
    expect(result.stops).toEqual(['chat function SIGINT', 'web page SIGINT']);
    expect(result.listening()).toBe(0);
    expect(result.raised).toEqual([]);
  });

  it('another stop signal stops both, then ends this process the same way', async () => {
    const result = machine({ then: 'SIGTERM' });
    await chat(result);
    expect(result.stops).toEqual(['chat function SIGTERM', 'web page SIGTERM']);
    expect(result.raised).toEqual(['SIGTERM']);
    expect(result.listening()).toBe(0);
  });

  // on Windows the console gave Ctrl+C to the children already, and a kill from here would end them before they clean up
  it('on Windows leaves a Ctrl+C to the processes themselves', async () => {
    vi.useFakeTimers();
    const result = machine({ os: 'win32', then: 'SIGINT' });
    const ending = chat(result);
    await vi.advanceTimersByTimeAsync(0);
    expect(result.stops).toEqual([]);
    for (const finish of result.exits.values()) finish(0);
    expect(await ending).toBeUndefined();
  });

  it('a process that ends by itself stops the other one, and is named', async () => {
    const result = machine({ then: { exit: 'chat function', code: 1 } });
    const error = await chat(result);
    expect(error?.message).toMatch(/the chat function stopped \(exit 1\)/);
    expect(result.stops).toContain('web page SIGINT');
    expect(result.output()).toContain('npm run db:stop');
  });

  it('kills what ignores the stop after a grace period', async () => {
    vi.useFakeTimers();
    const result = machine({ ignoresStop: ['chat function'] });
    const ending = chat(result);
    await vi.advanceTimersByTimeAsync(STOP_GRACE_MS - 1);
    expect(result.stops).not.toContain('chat function killed');
    await vi.advanceTimersByTimeAsync(1);
    expect(await ending).toBeUndefined();
    expect(result.stops).toContain('chat function killed');
  });

  it('a second Ctrl+C kills at once', async () => {
    const result = machine({ ignoresStop: ['chat function'] });
    const ending = chat(result);
    await vi.waitFor(() => expect(result.stops).toContain('chat function SIGINT'));
    result.signal('SIGINT');
    expect(await ending).toBeUndefined();
    expect(result.stops).toContain('chat function killed');
  });
});

describe('page preview', () => {
  const page = (options: Machine & FakeOptions = {}) => machine({ processes: 1, ...options });

  it('needs no Docker and no database: content build, then the dev server on whatever port is free', async () => {
    const result = page({ noDocker: true, env: { SUPABASE_URL: 'http://127.0.0.1:54321', VERCEL: '1' } });
    await previewAction.run(result.ctx, {});
    expect(result.events).toEqual(['content build', 'start web page']);
    // no --port: the dev server picks a free one, so one already running is left alone
    expect(result.specs[0]!.args.slice(1)).toEqual(['dev', '--open']);
    // an address in .env.local would proxy the chat to whatever listens there
    expect(result.specs[0]!.env['SUPABASE_URL']).toBe('');
    expect(result.specs[0]!.env['VERCEL']).toBe('');
    expect(result.output()).toMatch(/data\/personal/);
  });

  it('opens no browser without a terminal', async () => {
    const result = page({ interactive: false });
    await previewAction.run(result.ctx, {});
    expect(result.specs[0]!.args.slice(1)).toEqual(['dev']);
  });
});

