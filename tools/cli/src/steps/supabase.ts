// The Supabase project this clone deploys to: one you already have, or a new one.
import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import { portfolioCommand, toolCommand } from '@portfolio/platform-tools/commands';
import { readState, writeState } from '@portfolio/platform-tools/state';
import type { SupabaseOrg, SupabaseProject } from '@portfolio/platform-tools/supabase';
import { confirmed, IncompleteError, MissingFlagError, UsageError, type Context, type Flags, type Step, type StepStatus } from '../step';
import { checkProjectFlags, markCreating, PROJECT_FLAGS, withNameMasked } from './projects';

// the choices of `supabase projects create --region` in the pinned CLI
const REGIONS = [
  'ap-east-1', 'ap-northeast-1', 'ap-northeast-2', 'ap-south-1', 'ap-southeast-1', 'ap-southeast-2', 'ca-central-1',
  'eu-central-1', 'eu-central-2', 'eu-north-1', 'eu-west-1', 'eu-west-2', 'eu-west-3', 'sa-east-1',
  'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2',
];
// the first character keeps it from being read as a flag
const NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,62}$/;
const NAME_RULE = 'letters, digits, spaces, - _ . (starting with a letter or digit)';
// needs no escaping in a connection string or as a CLI argument, and cannot be read as a flag
const TYPED_PASSWORD = /^(?!-)[A-Za-z0-9._~-]{12,128}$/;
const PASSWORD_RULE = '12 to 128 letters, digits, - . _ ~, not starting with -';

const HEALTHY = 'ACTIVE_HEALTHY';
/** Statuses that waiting does not fix. */
const STUCK: Record<string, string> = {
  INACTIVE: 'is paused: restore it in the Supabase dashboard',
  INIT_FAILED: 'failed to start: delete it in the Supabase dashboard (or contact Supabase)',
  REMOVED: 'was removed: pick another project',
};
/** Of those, the ones that can never become usable; a paused project can. */
const DEAD = ['INIT_FAILED', 'REMOVED'];
const isDead = (project: SupabaseProject) => DEAD.includes(project.status ?? '');
const POLL_MS = 5000;
const POLLS = 60;

const dashboard = (ref: string) => `https://supabase.com/dashboard/project/${ref}`;
const passwordPage = (ref: string) => `${dashboard(ref)}/database/settings`;
const pickCommand = (ref: string) => portfolioCommand('supabase', '--project', ref);
const sameText = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function byIdOrName<T>(items: T[], asked: string, idOf: (item: T) => string, nameOf: (item: T) => string, what: string): T {
  const wanted = asked.trim();
  const byId = items.find((item) => idOf(item) === wanted);
  if (byId) return byId;
  const [first, ...rest] = items.filter((item) => sameText(nameOf(item), wanted));
  if (first && rest.length === 0) return first;
  throw new IncompleteError(
    first
      ? `More than one ${what} is called '${wanted}', so pass its id: ${[first, ...rest].map(idOf).join(', ')}. Nothing was changed.`
      // not repeated: what was passed may be a secret
      : `There is no ${what} with the name or id you gave in the account the CLI is logged in to. Nothing was changed.`,
  );
}

function record(ctx: Context, project: SupabaseProject): void {
  const saved = readState(ctx.root).supabase;
  writeState(ctx.root, { supabase: { ref: project.ref, name: project.name, orgId: project.orgId } });
  markCreating(ctx.root, 'supabase', undefined);
  // another project's password must never reach the secrets step
  if (ctx.handoff.dbPassword && ctx.handoff.dbPassword.ref !== project.ref) delete ctx.handoff.dbPassword;
  if (saved && saved.ref !== project.ref) {
    ctx.log(`This clone now uses ${project.name} instead of ${saved.name} (${saved.ref}). Anything already set up for the old project, such as secrets, has to be set up again.`);
  }
}

/** A new project takes a few minutes. It is already saved, so giving up here never leads to another one. */
async function waitUntilReady(ctx: Context, saved: SupabaseProject, justCreated: boolean): Promise<void> {
  if (!justCreated && saved.status === HEALTHY) return;
  const label = `Supabase project ${saved.name} (${saved.ref})`;
  for (let poll = 0; poll <= POLLS; poll++) {
    if (poll > 0) await ctx.task('Waiting for the project to be ready', () => ctx.sleep(POLL_MS), { quiet: true });
    if (poll === 1) ctx.log(`Waiting for ${label} to be ready (up to 5 minutes)...`);
    // a failed look says nothing about the project, so it is tried again
    const project = (await ctx.supabase.listProjects().catch(() => [])).find((p) => p.ref === saved.ref);
    const stuck = STUCK[project?.status ?? ''];
    if (stuck) throw new IncompleteError(`${label} ${stuck}, then run this step again.`);
    if (!project || (project.status !== undefined && project.status !== HEALTHY)) continue;
    // the API keys can lag behind; they are only tried here, not kept
    if (await ctx.supabase.apiKeys(saved.ref).then(() => true, () => false)) return;
  }
  throw new IncompleteError(`${label} is not ready after 5 minutes. It is saved: run this step again later, which waits for this project and creates nothing. Its state is at ${dashboard(saved.ref)}`);
}

async function use(ctx: Context, project: SupabaseProject): Promise<void> {
  // before saving: it would replace a working project and drop its password
  if (isDead(project)) throw new IncompleteError(`Supabase project ${project.name} (${project.ref}) ${STUCK[project.status ?? '']}. Nothing was changed.`);
  if (readState(ctx.root).supabase?.ref !== project.ref) {
    ctx.log(`Using ${project.name} (${project.ref}). Setup will put this app's tables, function and secrets into it, so it should not be a project another app uses.`);
  }
  record(ctx, project);
  await waitUntilReady(ctx, project, false);
}

/** What stops a second project of one name (Supabase allows it); an org id `orgs list` does not know counts as this one. */
const sameName = (projects: SupabaseProject[], orgs: SupabaseOrg[], orgId: string, name: string) =>
  projects.find((p) => sameText(p.name, name) && (p.orgId === orgId || !orgs.some((org) => org.id === p.orgId)));

async function useInstead(ctx: Context, existing: SupabaseProject): Promise<void> {
  // --project would be refused for it
  if (isDead(existing)) {
    throw new IncompleteError(`A project called ${existing.name} already exists (ref ${existing.ref}), but it ${STUCK[existing.status ?? '']}, so nothing was created. To create a new one, choose another name.`);
  }
  const found = `A project called ${existing.name} already exists (ref ${existing.ref}), so nothing was created.`;
  if (ctx.interactive && (await ctx.ui.confirm(`${found} Use that one?`, false))) return use(ctx, existing);
  throw new IncompleteError(`${found} To use it: \`${pickCommand(existing.ref)}\`. To create a different one, choose another name.`);
}

async function chooseOrg(ctx: Context, flags: Flags, orgs: SupabaseOrg[]): Promise<SupabaseOrg> {
  if (typeof flags['org'] === 'string') return byIdOrName(orgs, flags['org'], (o) => o.id, (o) => o.name, 'Supabase organization');
  const id = await ctx.ui.select('Which Supabase organization?', orgs.map((org) => ({ value: org.id, label: org.name, hint: org.id })));
  return byIdOrName(orgs, id, (o) => o.id, (o) => o.name, 'Supabase organization');
}

async function chooseName(ctx: Context, flags: Flags): Promise<string> {
  if (typeof flags['name'] === 'string') return flags['name'].trim();
  const folder = basename(ctx.root).replace(/[^A-Za-z0-9 _.-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 63) || 'portfolio';
  const name = (await ctx.ui.text('Name for the new Supabase project', folder)).trim();
  if (!NAME.test(name)) throw new IncompleteError(`'${name}' cannot be used: ${NAME_RULE}. Nothing was created.`);
  return name;
}

type Password = { value: string; generated: boolean; fromEnv?: boolean };

function generate(): Password {
  let value: string;
  do value = randomBytes(24).toString('base64url');
  while (value.startsWith('-'));
  return { value, generated: true };
}

// without a terminal: the variable the secrets step also reads, else generated; a flag would leave it in the shell history
async function choosePassword(ctx: Context): Promise<Password> {
  if (!ctx.interactive) {
    const given = ctx.env['SUPABASE_DB_PASSWORD'] ?? '';
    return TYPED_PASSWORD.test(given) ? { value: given, generated: false, fromEnv: true } : generate();
  }
  const choice = await ctx.ui.select('Database password for the new project', [
    { value: 'generate', label: 'Generate a strong one' },
    { value: 'type', label: 'Type my own', hint: 'hidden input' },
  ]);
  if (choice === 'generate') return generate();
  for (;;) {
    const value = await ctx.ui.password(`Database password (${PASSWORD_RULE})`);
    if (TYPED_PASSWORD.test(value)) return { value, generated: false };
    ctx.log(`That password cannot be used: it needs ${PASSWORD_RULE}.`);
  }
}

/** The one place a password may reach the screen: a person at a terminal who asks for it. */
async function explainPassword(ctx: Context, ref: string, password: Password): Promise<void> {
  const reset = `reset it at ${passwordPage(ref)}`;
  if (password.fromEnv) return ctx.log('The database password was taken from SUPABASE_DB_PASSWORD and is not saved or printed. Give the secrets step the same variable.');
  ctx.log(
    ctx.interactive
      ? `The database password is not saved anywhere. The secrets step gets it only in this same run; later it needs you to type it, or you ${reset}.`
      : `The database password was generated and is not saved or printed, and a later command cannot receive it. Before the secrets step needs it, ${reset}.`,
  );
  if (password.generated && ctx.interactive && (await ctx.ui.confirm("Show the generated password once, on this screen? It stays in your terminal's scrollback.", false))) {
    ctx.log(`Database password: ${password.value}`);
  }
}

async function create(ctx: Context, flags: Flags): Promise<void> {
  const orgs = await ctx.supabase.listOrgs();
  if (orgs.length === 0) throw new IncompleteError('This Supabase account has no organization. Create one (Free plan) at https://supabase.com/dashboard, then run this step again.');
  const org = await chooseOrg(ctx, flags, orgs);
  const name = await chooseName(ctx, flags);
  const region = typeof flags['region'] === 'string' ? flags['region'] : await ctx.ui.select('Which region? Pick one near your visitors.', REGIONS.map((value) => ({ value, label: value })));
  const clash = async () => sameName(await ctx.supabase.listProjects(), orgs, org.id, name);
  const early = await clash();
  if (early) return useInstead(ctx, early);
  const password = await choosePassword(ctx);

  const plan = `This creates a real Supabase project "${name}" in the organization ${org.name} (${org.id}), region ${region}. It counts against that organization's plan: the Free plan limits how many projects you can have, and a paid plan can charge for another one.`;
  if (flags['yes'] === true) ctx.log(plan);
  if (!(await confirmed(ctx, flags, `${plan} Create it?`, false))) throw new IncompleteError('Nothing was created.');
  // the questions can take minutes, so look again right before creating
  const late = await clash();
  if (late) return useInstead(ctx, late);

  markCreating(ctx.root, 'supabase', { orgId: org.id, name });
  let project: SupabaseProject;
  try {
    const made = await ctx.task(`Creating the Supabase project ${name}`, () => ctx.supabase.createProject({ orgId: org.id, name, region, dbPassword: password.value }));
    project = { ...made, name: made.name || name, orgId: made.orgId || org.id };
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    // the reply can be lost after the project was made: look before calling it failed
    let lookupFailed = false;
    const found = await clash().catch(() => {
      lookupFailed = true;
      return undefined;
    });
    if (!found) {
      const seen = lookupFailed ? `Could not check whether a project called "${name}" was created.` : `No project called "${name}" shows up.`;
      throw new IncompleteError(
        `${why}\n${seen} Run this step again: it looks for it first and does not create a second one of that name. If it turns up later, use it and reset its database password in the dashboard.`,
      );
    }
    ctx.log(`The Supabase CLI reported a failure, but the project was created (${why})`);
    project = found;
  }
  // a project that can never work must not replace the saved one
  if (isDead(project)) throw new IncompleteError(`Supabase project ${project.name} (${project.ref}) ${STUCK[project.status ?? '']}, then run this step again. Nothing was saved.`);
  record(ctx, project);
  ctx.handoff.dbPassword = { ref: project.ref, value: password.value };
  ctx.log(`Created ${project.name} (${project.ref}).`);
  await explainPassword(ctx, project.ref, password);
  await waitUntilReady(ctx, project, true);
}

/** The project an earlier run started to create and never recorded, if it exists. */
async function unfinished(ctx: Context, projects: SupabaseProject[]): Promise<SupabaseProject | undefined> {
  const { creating, supabase: saved } = readState(ctx.root);
  const pending = creating?.supabase;
  if (!pending) return undefined;
  const others = projects.filter((p) => p.ref !== saved?.ref && !isDead(p));
  return sameName(others, await ctx.supabase.listOrgs(), pending.orgId, pending.name);
}

// the record does not prove who made it: a refused creation leaves it too, and a teammate can use the name later
const unfinishedStory = (p: SupabaseProject) =>
  `An earlier run started creating "${p.name}" and recorded no project. A project with this name exists now (ref ${p.ref}, organization ${p.orgId}); it may or may not be from that run.`;

async function stopAtUnfinished(ctx: Context, projects: SupabaseProject[]): Promise<void> {
  const found = await unfinished(ctx, projects);
  if (found) {
    throw new IncompleteError(
      `${unfinishedStory(found)} Nothing was created. To use it: \`${pickCommand(found.ref)}\`. If it is not the one you want, pick another with --project, or run \`${portfolioCommand()}\` in a terminal and say no to it.`,
    );
  }
}

const notVisible = (saved: { ref: string; name: string }) =>
  `Supabase: the saved project ${saved.name} (${saved.ref}) is not in the account the CLI is logged in to. Log in to the right account (\`${toolCommand('supabase', 'login')}\`), or pick a project again.`;

async function createFromFlags(ctx: Context, flags: Flags, projects: SupabaseProject[], current: SupabaseProject | undefined): Promise<void> {
  const saved = readState(ctx.root).supabase;
  const { org } = flags as { org?: string };
  const name = typeof flags['name'] === 'string' ? flags['name'].trim() : undefined;
  if (current && name !== undefined && sameText(current.name, name)) {
    // asking again for the project this clone has is a retry, not a second project
    const orgId = org === undefined ? current.orgId : (await ctx.supabase.listOrgs()).find((o) => o.id === org || sameText(o.name, org))?.id;
    if (orgId === current.orgId) {
      ctx.log(`This clone already uses ${current.name} (${current.ref}): keeping it, nothing created.`);
      return use(ctx, current);
    }
  }
  await stopAtUnfinished(ctx, projects);
  if (saved && flags['replace'] !== true) {
    throw new IncompleteError(
      `This clone already uses ${saved.name} (${saved.ref})${current ? '' : ', which the account the CLI is logged in to cannot see'}, so nothing was created. To keep it, run without --create. To create another project anyway, add --replace.`,
    );
  }
  return create(ctx, flags);
}

async function choose(ctx: Context, flags: Flags, projects: SupabaseProject[]): Promise<void> {
  const ref = await ctx.ui.select('Which Supabase project?', [
    ...projects.map((p) => ({ value: p.ref, label: `${p.name} (${p.ref}, ${p.region})`, hint: `organization ${p.orgId}` })),
    { value: '+create', label: 'Create a new project' },
  ]);
  const picked = projects.find((p) => p.ref === ref);
  return picked ? use(ctx, picked) : create(ctx, flags);
}

function checkFlags(flags: Flags): void {
  checkProjectFlags(flags, ['org', 'name', 'region', 'replace']);
  const { name, region } = flags;
  if (typeof name === 'string' && !NAME.test(name)) throw new UsageError(`--name cannot be used: ${NAME_RULE}`);
  if (typeof region === 'string' && !REGIONS.includes(region)) throw new UsageError(`--region is one of ${REGIONS.join(', ')}`);
}

export const supabaseStep: Step = {
  id: 'supabase',
  title: 'Supabase project',
  options: { ...PROJECT_FLAGS, org: { type: 'string' }, region: { type: 'string' } },

  async detect(ctx): Promise<StepStatus> {
    const saved = readState(ctx.root).supabase;
    if (!saved) return 'todo';
    const project = (await ctx.supabase.listProjects()).find((p) => p.ref === saved.ref);
    if (!project) {
      ctx.log(notVisible(saved));
      return 'partial';
    }
    if (project.status !== undefined && project.status !== HEALTHY) {
      ctx.log(`Supabase: ${project.name} (${project.ref}) is not ready (${project.status}).`);
      return 'partial';
    }
    return 'done';
  },

  run: (given, flags) => withNameMasked(given, flags, async (ctx) => {
    checkFlags(flags);
    if (!ctx.interactive && flags['create'] === true) {
      const missing = ['org', 'name', 'region'].find((name) => flags[name] === undefined);
      if (missing) throw new MissingFlagError(`--${missing}`, 'needed to create a project');
    }
    const projects = await ctx.supabase.listProjects();
    const saved = readState(ctx.root).supabase;
    const current = projects.find((p) => p.ref === saved?.ref);

    if (typeof flags['project'] === 'string') return use(ctx, byIdOrName(projects, flags['project'], (p) => p.ref, (p) => p.name, 'Supabase project'));
    if (flags['create'] === true) return createFromFlags(ctx, flags, projects, current);
    if (!ctx.interactive) {
      await stopAtUnfinished(ctx, projects);
      if (current) return use(ctx, current);
      if (saved) throw new IncompleteError(notVisible(saved));
      throw new MissingFlagError('--project <ref or name>', 'or --create --org <id or name> --name <name> --region <region> --yes to make a new one');
    }

    const started = await unfinished(ctx, projects);
    if (started) {
      if (await ctx.ui.confirm(`${unfinishedStory(started)} Use it?`, false)) return use(ctx, started);
      markCreating(ctx.root, 'supabase', undefined);
    }
    if (current) {
      const choice = await ctx.ui.select(`This clone uses ${current.name} (${current.ref}).`, [
        { value: 'keep', label: `Keep ${current.name}` },
        { value: 'replace', label: 'Use a different project' },
      ]);
      if (choice === 'keep') return use(ctx, current);
    } else if (saved) {
      ctx.log(notVisible(saved));
    }
    return choose(ctx, flags, projects);
  }),
};
