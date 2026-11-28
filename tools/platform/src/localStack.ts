// Whether the local stack a write would reach is this clone's own: another project's database can answer on these ports.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { redact, runProcess, tail, type CliResult } from './run';

export type StackConfig = { projectId: string; api: number; db: number; ports: number[] };

export class LocalIdentityError extends Error {
  override readonly name = 'LocalIdentityError';
}

export function stackConfig(root: string): StackConfig {
  const toml = readFileSync(join(root, 'supabase', 'config.toml'), 'utf8');
  const portOf = (table: string) => Number(/^port *= *(\d+)/m.exec(toml.split(/^\[/m).find((part) => part.startsWith(`${table}]`)) ?? '')?.[1] ?? Number.NaN);
  const projectId = /^project_id *= *"([\w-]+)"/m.exec(toml)?.[1];
  const [api, db] = [portOf('api'), portOf('db')];
  // every uncommented `port` or `*_port` line
  const ports = [...toml.matchAll(/^(?:\w+_)?port *= *(\d+)/gm)].map((match) => Number(match[1]));
  if (!projectId || !api || !db) throw new LocalIdentityError('supabase/config.toml lacks project_id, [api] port or [db] port, so its ports cannot be checked.');
  return { projectId, api, db, ports };
}

export type Listener = { port: number; command: string };

type Run = (command: string, args: string[]) => Promise<CliResult>;
const runLsof: Run = (command, args) => runProcess(command, args, { timeoutMs: 15_000 }, command);

/** Who listens on these ports, from lsof (macOS, Linux). It shows only processes this user may see. */
export async function listeners(ports: number[], run: Run = runLsof): Promise<Listener[]> {
  const result = await run('lsof', ['-nP', '-w', '+c', '0', ...ports.map((port) => `-iTCP:${port}`), '-sTCP:LISTEN', '-Fpcn']);
  // 1 also means that one of the ports has no listener
  if (result.code !== 0 && !(result.code === 1 && result.stderr.trim() === '')) throw new Error(`lsof failed (exit ${result.code}): ${result.stderr.trim()}`);
  // -F prints one field a line, each after its letter: anything else is an lsof that ignored the options (BusyBox)
  if (result.stdout.split('\n').some((line) => line !== '' && !/^[pcfn]/.test(line))) throw new Error('lsof printed something that cannot be read: it is not the lsof this check needs');
  let command = '';
  return result.stdout.split('\n').flatMap((line) => {
    if (line.startsWith('c')) command = line.slice(1);
    const port = line.startsWith('n') ? Number(line.slice(line.lastIndexOf(':') + 1)) : Number.NaN;
    return ports.includes(port) ? [{ port, command }] : [];
  });
}

// what holds a published port: Docker Desktop, Docker Engine (also rootless), OrbStack, Lima and Podman's forwarder
const DOCKER_LISTENER = /^(com\.docker\.|docker(d|-proxy)?$|vpnkit|rootlesskit|orbstack|limactl|gvproxy)/i;

/** On macOS and Linux, nothing but Docker may listen on a port of the stack. Windows has no lsof. */
export async function assertOnlyDockerListens(ports: number[], { os, listeners: find }: { os: NodeJS.Platform; listeners: (ports: number[]) => Promise<Listener[]> }): Promise<void> {
  if (os === 'win32') return;
  const found = await find(ports).catch((error: unknown) => {
    throw new LocalIdentityError(`lsof could not be run (${error instanceof Error ? error.message : String(error)}), so who listens on the stack's ports cannot be checked: install lsof.`);
  });
  const foreign = [...new Set(found.filter((entry) => !DOCKER_LISTENER.test(entry.command)).map((entry) => `port ${entry.port} (${entry.command})`))];
  if (foreign.length > 0) {
    throw new LocalIdentityError(`Something that is not Docker listens on a port of this project's local stack: ${foreign.join(', ')}. Another project's database may be behind it. Stop that program yourself, or give this project other ports in supabase/config.toml.`);
  }
}

export type IdentityCheck = {
  config: StackConfig;
  /** The address the writes will use. */
  apiUrl: string;
  /** The local stack's service key. */
  serviceKey: string;
  docker(args: string[]): Promise<CliResult>;
  fetch: typeof fetch;
};

const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];

/** Passes only if a marker made in our own db container comes back through `apiUrl`, never sent there; any doubt throws. */
export async function proveOwnDatabase({ config, apiUrl, serviceKey, docker, fetch: fetchFn }: IdentityCheck): Promise<void> {
  const unproven = (why: string) =>
    new LocalIdentityError(
      `What answers at ${apiUrl} could not be shown to be this project's own database: ${why}. Nothing was written through that address. Another project's database may be behind it, so run nothing that writes to or rebuilds a local database until you know what listens there: \`lsof -nP -iTCP:${config.api} -sTCP:LISTEN\`.`,
    );
  let url: URL | undefined;
  try {
    url = new URL(apiUrl);
  } catch {
    url = undefined;
  }
  // checked before anything is sent: any other port may be another project's
  if (url?.protocol !== 'http:' || !LOOPBACK.includes(url.hostname) || url.port !== String(config.api)) {
    throw unproven(`it is not the local address on port ${config.api} of supabase/config.toml`);
  }

  const container = `supabase_db_${config.projectId}`;
  // `postgres` is the local stack's public default password
  const sql = (statement: string) => docker(['exec', '-e', 'PGPASSWORD=postgres', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', statement]);
  const marker = `portfolio-identity-check-${randomUUID()}`;
  const made = await sql(`insert into public.corpus_versions (note) values ('${marker}')`);
  if (made.code !== 0) {
    const said = tail(redact(made.stderr.trim(), [serviceKey]), 500);
    throw unproven(`a marker could not be written inside the container ${container}${said && ` (${said})`}`);
  }
  try {
    let rows: unknown;
    try {
      const response = await fetchFn(`${url.origin}/rest/v1/corpus_versions?select=note&status=eq.draft&order=created_at.desc&limit=20`, {
        headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}` },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      rows = response.ok ? await response.json() : undefined;
    } catch {
      // not quoted: the cause can carry the key
      rows = undefined;
    }
    if (!Array.isArray(rows) || !rows.some((row) => (row as { note?: unknown } | null)?.note === marker)) {
      throw unproven(`the marker made inside the container ${container} did not come back through it`);
    }
  } finally {
    // an empty draft left behind would be harmless
    await sql(`delete from public.corpus_versions where note = '${marker}'`).catch(() => undefined);
  }
}
