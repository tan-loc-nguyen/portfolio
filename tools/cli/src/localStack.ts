// Is the local stack safe to start or write to? Another project's database can answer on these ports, so any doubt stops.
import { assertOnlyDockerListens, LocalIdentityError, proveOwnDatabase, stackConfig as readStackConfig, type StackConfig } from '@portfolio/platform-tools/local-stack';
import { IncompleteError, type Context } from './step';

export type { StackConfig };

/** The services of a Supabase stack that publish a port; each container is named `supabase_<service>_<project id>`. */
const SERVICES = ['db', 'kong', 'studio', 'inbucket', 'analytics', 'pooler', 'edge_runtime'];
const DOCKER_LINK = 'https://docs.docker.com/get-started/get-docker/';
const REFUSED = 'Nothing was started, written or reset.';

/** A refusal of the shared checks ends the step, saying what was left undone. */
const refusing = (left: string) => (error: unknown): never => {
  if (!(error instanceof LocalIdentityError)) throw error;
  throw new IncompleteError(`${error.message} ${left}`);
};

export function stackConfig(root: string): StackConfig {
  try {
    return readStackConfig(root);
  } catch (error) {
    return refusing(REFUSED)(error);
  }
}

type Container = { name: string; ports: number[] };

/** The running containers and the host ports each publishes (`0.0.0.0:55321->8000/tcp`, also as a range). */
async function containers(ctx: Context): Promise<Container[]> {
  const result = await ctx.docker(['ps', '--format', '{{.Names}}\t{{.Ports}}']);
  if (result.code !== 0) {
    throw new IncompleteError(`Docker is installed but not running, or this user may not use it: start Docker Desktop (on Linux, the docker service), then run this again. ${REFUSED}`);
  }
  return result.stdout.split('\n').filter(Boolean).map((line) => {
    const [name = '', published = ''] = line.split('\t');
    const ports = [...published.matchAll(/:(\d+)(?:-(\d+))?->/g)].flatMap(([, from, to]) => Array.from({ length: Number(to ?? from) - Number(from) + 1 }, (_, i) => Number(from) + i));
    return { name, ports };
  });
}

/** Docker is checked, never installed. */
export async function assertDocker(ctx: Context): Promise<void> {
  if (ctx.probe('docker') === null) {
    throw new IncompleteError(`The chat preview needs Docker, which is not installed. It is never installed for you: get it from ${DOCKER_LINK}, then run this again. ${REFUSED}`);
  }
  await containers(ctx);
}

/** Every port of the config is free, or published by this project's own container (the API and database by their own). */
export async function assertStackPorts(ctx: Context, config: StackConfig, left: string = REFUSED): Promise<void> {
  const running = await containers(ctx);
  const own = SERVICES.map((service) => `supabase_${service}_${config.projectId}`);
  const taken = (port: number, by: string) =>
    new IncompleteError(
      `Port ${port} is in use by something that is not this project's local stack (${by}). Another project's database may be behind it, so this stops here. ${left} Stop that program yourself, or give this project other ports in supabase/config.toml.`,
    );
  const unpublished = config.ports.filter((port) => {
    // the exact name: a project called my_<id> ends the same way
    const allowed = port === config.api ? [`supabase_kong_${config.projectId}`] : port === config.db ? [`supabase_db_${config.projectId}`] : own;
    const publishers = running.filter((container) => container.ports.includes(port)).map((container) => container.name);
    const foreign = publishers.filter((name) => !allowed.includes(name));
    if (foreign.length > 0) throw taken(port, `container ${foreign.join(', ')}`);
    return publishers.length === 0;
  });
  // together: where a refusal is slow (Windows), one after another takes too long
  const answering = await Promise.all(unpublished.map(async (port) => ({ port, inUse: await ctx.portInUse(port) })));
  const busy = answering.find((entry) => entry.inUse);
  if (busy) throw taken(busy.port, 'not one of its containers');
  // a port our containers publish can still be answered by a program bound to this machine alone: lsof shows it
  await assertOnlyDockerListens(config.ports, { os: ctx.os, listeners: (ports) => ctx.listeners(ports) }).catch(refusing(left));
}

/** The API and database ports are published by this project's containers, and nothing else is seen on any port. */
async function assertStackOurs(ctx: Context, config: StackConfig, left: string): Promise<void> {
  await assertStackPorts(ctx, config, left);
  const running = await containers(ctx);
  const publishes = (service: string, port: number) => running.some((c) => c.name === `supabase_${service}_${config.projectId}` && c.ports.includes(port));
  if (!publishes('kong', config.api) || !publishes('db', config.db)) {
    throw new IncompleteError(`This project's containers do not publish ports ${config.api} and ${config.db}, so whose database would be written to is not known. ${left}`);
  }
}

/** Before a write, and before the page passes anything on: what answers at `local.url` is this project's own database. */
export async function proveStack(ctx: Context, config: StackConfig, local: { url: string; serviceRoleKey: string }, left: string): Promise<void> {
  await assertStackOurs(ctx, config, left);
  await proveOwnDatabase({ config, apiUrl: local.url, serviceKey: local.serviceRoleKey, docker: (args) => ctx.docker(args), fetch: ctx.fetch }).catch(refusing(left));
}
