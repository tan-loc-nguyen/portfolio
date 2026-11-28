// Whether the local stack a write would reach is this clone's own. Docker, lsof and the API are fakes here.
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assertOnlyDockerListens, listeners, LocalIdentityError, proveOwnDatabase, stackConfig } from './localStack';
import { workspaceRoot, type CliResult } from './run';

const FIXTURE_ROOT = join(import.meta.dirname, '__fixtures__');
const config = { projectId: 'portfolio', api: 55321, db: 55322, ports: [55321, 55322] };
const KEY = 'sb_secret_SENTINELlocal';
const API = 'http://127.0.0.1:55321';
const ok = (stdout = ''): CliResult => ({ stdout, stderr: '', code: 0 });

describe('stackConfig', () => {
  it('reads the ports and project id of supabase/config.toml', () => {
    const read = stackConfig(FIXTURE_ROOT);
    expect(read).toMatchObject({ projectId: 'portfolio', api: 55321, db: 55322 });
    // every uncommented port line, and no other
    expect(read.ports).toEqual([55321, 55322, 55320, 55329, 55323, 55324, 55328, 55327]);
  });

  // a fork may change both, so this holds it to what the file says rather than to the shipped values
  it("reads this clone's own supabase/config.toml, whatever it picked", () => {
    const toml = readFileSync(join(workspaceRoot(), 'supabase/config.toml'), 'utf8');
    const portIn = (table: string) => Number(new RegExp(`^port *= *(\\d+)`, 'm').exec(toml.split(/^\[/m).find((part) => part.startsWith(`${table}]`)) ?? '')?.[1]);
    const read = stackConfig(workspaceRoot());
    expect(read).toMatchObject({ projectId: /^project_id *= *"(.+)"/m.exec(toml)?.[1], api: portIn('api'), db: portIn('db') });
    expect(read.ports).toEqual(expect.arrayContaining([read.api, read.db]));
    expect(read.ports.length).toBeGreaterThanOrEqual(8);
  });
});

/** The database in this project's container, and whatever answers the API address: the same one, or another. */
function machine({ answeredBy = 'ours' as 'ours' | 'another' | 'nothing' | 'echo', execFails = false, reply = undefined as Response | undefined } = {}) {
  const ours = new Set<string>();
  const execs: string[][] = [];
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const docker = async (args: string[]): Promise<CliResult> => {
    execs.push(args);
    if (execFails) return { stdout: '', stderr: 'Error: No such container', code: 1 };
    const sql = args.at(-1)!;
    const marker = /'([^']+)'/.exec(sql)![1]!;
    if (sql.startsWith('insert')) ours.add(marker);
    else ours.delete(marker);
    return ok('INSERT 0 1');
  };
  const fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
    requests.push({ url: String(url), init });
    if (answeredBy === 'nothing') throw new Error(`connect failed ${KEY}`);
    if (reply) return reply;
    if (answeredBy === 'echo') return Response.json([{ note: new URL(String(url)).searchParams.get('note') ?? 'x' }]);
    return Response.json(answeredBy === 'ours' ? [...ours].map((note) => ({ note })) : [{ note: 'their own draft' }]);
  }) as typeof globalThis.fetch;
  return { docker, fetch, ours, execs, requests };
}
const prove = (fake: ReturnType<typeof machine>, apiUrl = API) => proveOwnDatabase({ config, apiUrl, serviceKey: KEY, docker: fake.docker, fetch: fake.fetch });

describe('proveOwnDatabase', () => {
  it('passes when a marker made inside this project\'s database container comes back through the address, then removes it', async () => {
    const fake = machine();
    await prove(fake);
    expect(fake.execs).toHaveLength(2);
    for (const args of fake.execs) expect(args.slice(0, 4)).toEqual(['exec', '-e', 'PGPASSWORD=postgres', 'supabase_db_portfolio']);
    expect(fake.execs[0]!.at(-1)).toMatch(/^insert into public\.corpus_versions \(note\) values \('portfolio-identity-check-[0-9a-f-]{36}'\)$/);
    expect(fake.execs[1]!.at(-1)).toMatch(/^delete from public\.corpus_versions where note = 'portfolio-identity-check-/);
    expect(fake.ours.size).toBe(0);
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]!.url.startsWith(`${API}/rest/v1/corpus_versions?`)).toBe(true);
    expect(fake.requests[0]!.init.redirect).toBe('error');
  });

  // a listener that repeats what it is asked would pass a query that carries the marker
  it('never sends the marker to the address', async () => {
    const fake = machine({ answeredBy: 'echo' });
    await expect(prove(fake)).rejects.toThrow(LocalIdentityError);
    expect(fake.requests[0]!.url).not.toContain('identity-check');
  });

  it.each([
    ['another database answers', machine({ answeredBy: 'another' })],
    ['nothing answers', machine({ answeredBy: 'nothing' })],
    ['the reply is an error', machine({ reply: new Response('nope', { status: 404 }) })],
    ['the reply is not a list', machine({ reply: new Response('{"note":1}') })],
    ['the reply is not JSON', machine({ reply: new Response('<html>') })],
  ])('fails closed when %s, and still removes the marker', async (_what, fake) => {
    const error = await prove(fake).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(LocalIdentityError);
    expect(error?.message).toMatch(/could not be shown to be this project's own database/);
    expect(error?.message).toContain('lsof -nP -iTCP:55321 -sTCP:LISTEN');
    expect(error?.message).not.toMatch(/db:reset|db reset|SENTINEL/);
    expect(fake.execs.at(-1)!.at(-1)).toMatch(/^delete /);
  });

  it('fails when this project has no database container, before asking the address anything', async () => {
    const fake = machine({ execFails: true });
    await expect(prove(fake)).rejects.toThrow(/supabase_db_portfolio/);
    expect(fake.requests).toEqual([]);
  });

  it('says what Docker reported when the marker cannot be written, without the service key', async () => {
    const fake = machine();
    fake.docker = async () => ({ stdout: '', stderr: `ERROR:  relation "public.corpus_versions" does not exist ${KEY}\n`, code: 1 });
    const error = await prove(fake).catch((e: unknown) => e as Error);
    expect(error?.message).toMatch(/marker could not be written inside the container supabase_db_portfolio \(ERROR: {2}relation "public\.corpus_versions" does not exist \*\*\*\)/);
    expect(error?.message).not.toContain('SENTINEL');
  });

  // port 54321 on this machine is another project's: it is not even asked
  it.each(['http://127.0.0.1:54321', 'http://example.com:55321', 'https://127.0.0.1:55321', 'nonsense'])('refuses the address %s without touching Docker or the network', async (apiUrl) => {
    const fake = machine();
    await expect(prove(fake, apiUrl)).rejects.toThrow(LocalIdentityError);
    expect(fake.execs).toEqual([]);
    expect(fake.requests).toEqual([]);
  });
});

describe('assertOnlyDockerListens', () => {
  const check = (found: Array<{ port: number; command: string }>, os: NodeJS.Platform = 'darwin') => assertOnlyDockerListens(config.ports, { os, listeners: async () => found });

  it.each(['com.docker.backend', 'com.docker.vpnkit', 'docker-proxy', 'dockerd', 'vpnkit-bridge', 'rootlesskit', 'OrbStack Helper', 'limactl', 'gvproxy'])('accepts %s', async (command) => {
    await expect(check([{ port: 55321, command }])).resolves.toBeUndefined();
  });

  it.each(['postgres', 'supabase', 'node', 'ssh', 'kong', 'mydocker'])('refuses %s on a stack port, naming both', async (command) => {
    const error = await check([{ port: 55321, command: 'com.docker.backend' }, { port: 55322, command }]).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(LocalIdentityError);
    expect(error?.message).toContain(`port 55322 (${command})`);
  });

  it('refuses when lsof cannot be run', async () => {
    const broken = assertOnlyDockerListens(config.ports, { os: 'linux', listeners: async () => Promise.reject(new Error('could not run lsof: not found')) });
    await expect(broken).rejects.toThrow(/lsof.*cannot be checked/s);
  });

  it('is not run on Windows, which has no lsof', async () => {
    await expect(assertOnlyDockerListens(config.ports, { os: 'win32', listeners: async () => Promise.reject(new Error('called')) })).resolves.toBeUndefined();
  });
});

describe('listeners', () => {
  const run = (result: CliResult) => {
    const calls: Array<{ command: string; args: string[] }> = [];
    return {
      calls,
      listeners: (ports: number[]) =>
        listeners(ports, async (command, args) => {
          calls.push({ command, args });
          return result;
        }),
    };
  };

  it('asks lsof about the given ports only, and reads who listens on each', async () => {
    const fake = run(ok('p1\nccom.docker.backend\nf10\nn*:55321\nf11\nn[::1]:55322\np2\ncpostgres\nf5\nn127.0.0.1:55322\n'));
    expect(await fake.listeners([55321, 55322])).toEqual([
      { port: 55321, command: 'com.docker.backend' },
      { port: 55322, command: 'com.docker.backend' },
      { port: 55322, command: 'postgres' },
    ]);
    expect(fake.calls).toEqual([{ command: 'lsof', args: ['-nP', '-w', '+c', '0', '-iTCP:55321', '-iTCP:55322', '-sTCP:LISTEN', '-Fpcn'] }]);
  });

  // lsof ends with 1 also when one of several ports has no listener
  it.each([
    [{ stdout: '', stderr: '', code: 1 }, []],
    [{ stdout: 'p2\ncpostgres\nn127.0.0.1:55322\n', stderr: '', code: 1 }, [{ port: 55322, command: 'postgres' }]],
  ])('reads exit 1 without an error as what it printed (%j)', async (result, found) => {
    expect(await run(result).listeners([55321, 55322])).toEqual(found);
  });

  it.each([
    { stdout: '', stderr: 'lsof: illegal option', code: 1 },
    { stdout: '', stderr: '', code: 2 },
  ])('throws when it cannot tell (%j)', async (result) => {
    await expect(run(result).listeners([55321])).rejects.toThrow(/lsof failed/);
  });

  // BusyBox's lsof takes no options: it lists every open file, and would read as "nobody listens"
  it('throws on output that is not what -F prints, and that refuses like a missing lsof', async () => {
    const busybox = run(ok('1\t/bin/busybox\t/dev/null\n1\t/bin/busybox\tsocket:[1234]\n'));
    await expect(busybox.listeners([55321])).rejects.toThrow(/lsof.*cannot be read/);
    await expect(assertOnlyDockerListens([55321], { os: 'linux', listeners: busybox.listeners })).rejects.toThrow(/lsof.*cannot be checked.*install lsof/s);
  });

  // the real lsof, asked only about a throwaway listener of this test on a random free port
  const servers: Server[] = [];
  afterEach(async () => void (await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))))));
  const listen = () =>
    new Promise<number>((resolve) => {
      const server = createServer().listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
      servers.push(server);
    });

  it.skipIf(process.platform === 'win32')('finds a real Node listener, also beside a port with none, and refuses it as foreign', async () => {
    const [taken, closed] = [await listen(), await listen()];
    await new Promise((done) => servers.pop()!.close(done));
    const found = await listeners([taken, closed]);
    expect(found.map((entry) => entry.port)).toEqual([taken]);
    expect(found[0]!.command).toMatch(/node/i);
    await expect(assertOnlyDockerListens([taken, closed], { os: process.platform, listeners })).rejects.toThrow(`port ${taken}`);
    expect(await listeners([closed])).toEqual([]);
  });
});
