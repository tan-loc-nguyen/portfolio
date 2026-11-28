// The Vercel project of this clone: picked or created, connected to your GitHub repo, with a deploy hook and a site URL.
import { basename } from 'node:path';
import { portfolioCommand, SETUP_COMMAND, toolCommand } from '@portfolio/platform-tools/commands';
import { ToolMissingError } from '@portfolio/platform-tools/run';
import { readState, writeState } from '@portfolio/platform-tools/state';
import type { GitLink, VercelProject, VercelScope } from '@portfolio/platform-tools/vercel';
import { confirmed, IncompleteError, MissingFlagError, UsageError, type Context, type Flags, type Step, type StepStatus } from '../step';
import { checkProjectFlags, markCreating, PROJECT_FLAGS, withNameMasked } from './projects';

/** The corpus release calls this hook, and it has to build what CI tested: main. */
const HOOK = 'corpus-release';
const BRANCH = 'main';

// Vercel's rules for a new name; the first character keeps it from being read as a flag
const NEW_NAME = /^(?!.*---)[a-z0-9][a-z0-9._-]{0,99}$/;
const NAME_RULE = 'lowercase letters, digits, - _ . (starting with a letter or digit, no ---)';
const ID_OR_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const DOMAIN = /^([a-z0-9-]+\.)+[a-z0-9-]+$/i;

const NOT_INSTALLED = `The Vercel CLI is not installed in this project. It comes with the project's dependencies: run \`${SETUP_COMMAND}\`. If it is still missing, your copy does not include it yet: get the latest version of the project.`;

const pickCommand = (projectId: string) => portfolioCommand('vercel', '--project', projectId);
const isRepo = (link: GitLink, repo: string) => link.type === 'github' && link.repo.toLowerCase() === repo.toLowerCase();
const wrongBranch = (link: GitLink) => link.productionBranch !== null && link.productionBranch !== BRANCH;

/** Stops before anything is changed on a project that builds something else. */
function assertUsable(project: VercelProject, link: GitLink, repo: string): void {
  if (!isRepo(link, repo)) {
    throw new IncompleteError(
      `The Vercel project ${project.name} is connected to ${link.repo}, not to your repo ${repo}, so nothing was changed. If it is the right project, disconnect that repo yourself (project, Settings, Git) and run this step again. If not, pick another one (--project, or --create --name <new name> --replace).`,
    );
  }
  if (wrongBranch(link)) {
    throw new IncompleteError(
      `The production branch of ${project.name} is ${link.productionBranch}, so a deploy hook for ${BRANCH} would only build previews. Set the production branch to ${BRANCH} in the Vercel dashboard (project settings), then run this step again.`,
    );
  }
}

async function connect(ctx: Context, project: VercelProject, repo: string): Promise<void> {
  // read right before: when another repo is connected, `git connect --yes` replaces it without asking
  if (!(await ctx.vercel.gitLink(project))) {
    try {
      await ctx.vercel.gitConnect(project, repo);
    } catch (error) {
      // the reply can be lost after the connection was made
      if (!(await ctx.vercel.gitLink(project).catch(() => null))) {
        throw new IncompleteError(
          `${error instanceof Error ? error.message : String(error)}\nCheck that the Vercel GitHub app can see ${repo} (https://github.com/apps/vercel) and that your Vercel account is linked to GitHub, then run this step again: it keeps this project.`,
        );
      }
    }
  }
  const link = await ctx.vercel.gitLink(project);
  if (!link) throw new IncompleteError(`Vercel does not show ${project.name} as connected to ${repo}. Run this step again in a moment.`);
  assertUsable(project, link, repo);
  ctx.log(`Connected ${project.name} to ${repo}.`);
}

/** The addresses the project serves, a custom one first. */
async function siteUrls(ctx: Context, project: VercelProject): Promise<string[]> {
  const domains = (await ctx.vercel.productionDomains(project)).filter((name) => DOMAIN.test(name)).map((name) => name.toLowerCase());
  return [...domains.filter((name) => !name.endsWith('.vercel.app')), ...domains.filter((name) => name.endsWith('.vercel.app'))].map((name) => `https://${name}`);
}

async function saveSiteUrl(ctx: Context, project: VercelProject): Promise<void> {
  const served = await siteUrls(ctx, project);
  const before = readState(ctx.root).siteUrl;
  // the address in use stays while the project serves it: Settings, Domain chose it
  const siteUrl = before && served.includes(before) ? before : served[0];
  if (siteUrl === undefined) {
    // an undefined value is left out of the JSON, which removes the key
    writeState(ctx.root, { siteUrl: undefined as unknown as string });
    throw new IncompleteError(
      `${project.name} has no production domain yet, so no site URL was saved. Add one in the Vercel dashboard (project ${project.name}, Settings, Domains; a free one looks like ${project.name}.vercel.app), then run this step again.`,
    );
  }
  if (before && before !== siteUrl) ctx.log(`The site URL changed from ${before}. If the secrets were already set, set them again so the chat allows the new address.`);
  writeState(ctx.root, { siteUrl });
  ctx.log(`Site URL: ${siteUrl}`);
}

function record(ctx: Context, project: VercelProject): void {
  const saved = readState(ctx.root).vercel;
  if (saved && saved.projectId !== project.projectId) {
    ctx.log(`This clone now uses the Vercel project ${project.name} instead of ${saved.name} (${saved.projectId}). Anything already set up for the old one, such as secrets and the site address, has to be set up again.`);
  }
  writeState(ctx.root, {
    vercel: { projectId: project.projectId, orgId: project.orgId, name: project.name },
    // the old address belongs to the old project
    ...(saved?.projectId !== project.projectId && { siteUrl: undefined as unknown as string }),
  });
  markCreating(ctx.root, 'vercel', undefined);
}

/** Brings a project to: recorded, connected to `repo`, hooked, with its site URL. `approved`: a yes already covered it. */
async function setUp(ctx: Context, flags: Flags, project: VercelProject, repo: string, approved = false): Promise<void> {
  const link = await ctx.vercel.gitLink(project);
  if (link) assertUsable(project, link, repo);
  const hooked = link !== null && (await ctx.vercel.deployHookUrl(project, HOOK, BRANCH)) !== null;
  const changes = [...(link ? [] : [`connect it to the GitHub repo ${repo}`]), ...(hooked ? [] : [`create the deploy hook ${HOOK} for ${BRANCH}`])];
  if (changes.length > 0 && !approved) {
    const plan = `This changes your Vercel project ${project.name} (${project.projectId}): it will ${changes.join(' and ')}.`;
    if (flags['yes'] === true) ctx.log(plan);
    if (!(await confirmed(ctx, flags, `${plan} Continue?`, false))) throw new IncompleteError('Nothing was changed.');
    // the question can take minutes, and what is saved next must still be usable
    const now = await ctx.vercel.gitLink(project);
    if (now) assertUsable(project, now, repo);
  }
  record(ctx, project);
  if (!link) await connect(ctx, project, repo);
  if (!hooked) {
    // its URL lets anyone start a deploy: it stays on Vercel, and is never printed or saved
    await ctx.vercel.ensureDeployHook(project, HOOK, BRANCH);
    ctx.log(`Deploy hook ${HOOK} for ${BRANCH}: ready.`);
  }
  await saveSiteUrl(ctx, project);
}

async function lookUp(ctx: Context, flags: Flags, wanted: string, repo: string): Promise<void> {
  const scope = await ctx.vercel.currentScope();
  // asked for directly: the list stops at 100 projects
  const project = await ctx.vercel.findProject(wanted, scope.orgId);
  if (!project) {
    // not repeated: what was passed may be a secret
    throw new IncompleteError(`There is no Vercel project with the name or id you gave in ${scope.label}. If it belongs to another team, switch to it (\`${toolCommand('vercel', 'switch')}\`). Nothing was changed.`);
  }
  return setUp(ctx, flags, project, repo);
}

/** For a flag that names the saved project: another team, now current, can have its own project of that name. */
async function keepByName(ctx: Context, flags: Flags, current: VercelProject, repo: string): Promise<void> {
  const scope = await ctx.vercel.currentScope();
  const there = await ctx.vercel.findProject(current.name, scope.orgId);
  if (there && there.projectId !== current.projectId) {
    throw new IncompleteError(
      `Two projects are called ${current.name}: the saved one (${current.projectId}, team ${current.orgId}) and one in ${scope.label} (${there.projectId}). Nothing was changed. Pass the id of the one you mean: \`${pickCommand(current.projectId)}\` or \`${pickCommand(there.projectId)}\`.`,
    );
  }
  ctx.log(`Keeping the saved Vercel project ${current.name} (${current.projectId}), team ${current.orgId}. Nothing is created.`);
  return setUp(ctx, flags, current, repo);
}

async function useInstead(ctx: Context, flags: Flags, existing: VercelProject, repo: string): Promise<void> {
  const found = `A Vercel project called ${existing.name} already exists (${existing.projectId}), so nothing was created.`;
  if (ctx.interactive && (await ctx.ui.confirm(`${found} Use that one?`, false))) return setUp(ctx, flags, existing, repo);
  throw new IncompleteError(`${found} To use it: \`${pickCommand(existing.projectId)}\`. To create a different one, choose another name.`);
}

async function chooseName(ctx: Context, flags: Flags): Promise<string> {
  if (typeof flags['name'] === 'string') return flags['name'];
  const folder = basename(ctx.root).toLowerCase().replace(/[^a-z0-9_.]+/g, '-').replace(/^[^a-z0-9]+|-+$/g, '').slice(0, 100) || 'portfolio';
  const name = (await ctx.ui.text('Name for the new Vercel project', folder)).trim();
  if (!NEW_NAME.test(name)) throw new IncompleteError(`'${name}' cannot be used: ${NAME_RULE}. Nothing was created.`);
  return name;
}

async function create(ctx: Context, flags: Flags, repo: string): Promise<void> {
  const scope: VercelScope = await ctx.vercel.currentScope();
  const name = await chooseName(ctx, flags);
  // by name, so a project beyond the list of 100 is found too
  const taken = () => ctx.vercel.findProject(name, scope.orgId);
  const early = await taken();
  if (early) return useInstead(ctx, flags, early, repo);

  const plan = `This creates a real Vercel project "${name}" in ${scope.label}, connects it to the GitHub repo ${repo} and creates the deploy hook ${HOOK} for ${BRANCH}. It counts against the plan and limits of that account or team, and on a paid plan it can cost money.`;
  if (flags['yes'] === true) ctx.log(plan);
  if (!(await confirmed(ctx, flags, `${plan} Create it?`, false))) throw new IncompleteError('Nothing was created.');
  const late = await taken();
  if (late) return useInstead(ctx, flags, late, repo);

  markCreating(ctx.root, 'vercel', { orgId: scope.orgId ?? '', name });
  let project: VercelProject;
  try {
    project = await ctx.task(`Creating the Vercel project ${name}`, () => ctx.vercel.createProject(name, scope.orgId));
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    // the reply can be lost after the project was made: look before calling it failed
    let lookupFailed = false;
    const found = await taken().catch(() => {
      lookupFailed = true;
      return null;
    });
    if (!found) {
      const seen = lookupFailed ? `Could not check whether a project called "${name}" was created.` : `No project called "${name}" shows up.`;
      throw new IncompleteError(`${why}\n${seen} Run this step again: it looks for it first and does not create a second one of that name.`);
    }
    ctx.log(`The Vercel CLI reported a failure, but the project was created (${why})`);
    project = found;
  }
  // saved before anything else can fail, so a re-run carries on with it
  record(ctx, project);
  ctx.log(`Created ${project.name} (${project.projectId}).`);
  return setUp(ctx, flags, project, repo, true);
}

/** The project an earlier run started to create and never recorded, if it exists. */
async function unfinished(ctx: Context): Promise<VercelProject | null> {
  const { creating, vercel: saved } = readState(ctx.root);
  const pending = creating?.vercel;
  if (!pending) return null;
  const found = await ctx.vercel.findProject(pending.name, pending.orgId || null);
  return found && found.projectId !== saved?.projectId ? found : null;
}

// the record does not prove who made it: a refused creation leaves it too, and anyone can use the name later
const unfinishedStory = (p: VercelProject) =>
  `An earlier run started creating "${p.name}" and recorded no project. A project with this name exists now (${p.projectId}); it may or may not be from that run.`;

async function stopAtUnfinished(ctx: Context): Promise<void> {
  const found = await unfinished(ctx);
  if (found) {
    throw new IncompleteError(
      `${unfinishedStory(found)} Nothing was changed. To use it: \`${pickCommand(found.projectId)}\`. If it is not the one you want, pick another with --project, or run \`${portfolioCommand()}\` in a terminal and say no to it.`,
    );
  }
}

const notVisible = (saved: { projectId: string; name: string }) =>
  `Vercel: this login cannot see the saved project ${saved.name} (${saved.projectId}). Log in to the right account (\`${toolCommand('vercel', 'login')}\`), or pick a project again.`;

async function choose(ctx: Context, flags: Flags, repo: string): Promise<void> {
  const scope = await ctx.vercel.currentScope();
  const projects = await ctx.vercel.listProjects(scope.orgId ?? '');
  const choice = await ctx.ui.select(`Which Vercel project, in ${scope.label}?`, [
    ...projects.map((p) => ({ value: p.projectId, label: p.name })),
    { value: '+other', label: 'Another one: type its name or id', hint: 'the list shows at most 100' },
    { value: '+create', label: 'Create a new project' },
  ]);
  if (choice === '+create') return create(ctx, flags, repo);
  if (choice === '+other') {
    const wanted = (await ctx.ui.text('Project name or id', '')).trim();
    if (!ID_OR_NAME.test(wanted)) throw new IncompleteError(`'${wanted}' is not a project name or id. Nothing was changed.`);
    return lookUp(ctx, flags, wanted, repo);
  }
  const picked = projects.find((p) => p.projectId === choice);
  if (!picked) throw new IncompleteError('No project was picked. Nothing was changed.');
  return setUp(ctx, flags, picked, repo);
}

function checkFlags(ctx: Context, flags: Flags): void {
  checkProjectFlags(flags, ['name', 'replace']);
  const { name, project } = flags;
  if (typeof name === 'string' && !NEW_NAME.test(name)) throw new UsageError(`--name cannot be used: ${NAME_RULE}`);
  if (typeof project === 'string' && !ID_OR_NAME.test(project)) throw new UsageError('--project is a project name or id (letters, digits, - _ .)');
  if (!ctx.interactive && flags['create'] === true && name === undefined) throw new MissingFlagError('--name', 'needed to create a project');
}

async function run(ctx: Context, flags: Flags): Promise<void> {
  // the repo the GitHub step recorded, never whatever origin happens to be
  const repo = readState(ctx.root).github?.repo;
  if (!repo) throw new IncompleteError(`The Vercel project is connected to your own GitHub repo, and none is recorded yet. Run \`${portfolioCommand('github')}\` first.`);
  checkFlags(ctx, flags);
  const saved = readState(ctx.root).vercel;
  const current = saved ? await ctx.vercel.findProject(saved.projectId, saved.orgId) : null;

  const wanted = flags['project'];
  if (typeof wanted === 'string') {
    // an id names one project in any team; a name does not
    if (current && wanted === current.projectId) return setUp(ctx, flags, current, repo);
    if (current && wanted === current.name) return keepByName(ctx, flags, current, repo);
    return lookUp(ctx, flags, wanted, repo);
  }
  if (flags['create'] === true) {
    // asking again for the saved project is a retry, not a second project
    if (current && flags['name'] === current.name) return keepByName(ctx, flags, current, repo);
    await stopAtUnfinished(ctx);
    if (saved && flags['replace'] !== true) {
      throw new IncompleteError(
        `This clone already uses ${saved.name} (${saved.projectId})${current ? '' : ', which this login cannot see'}, so nothing was created. To keep it, run without --create. To create another project anyway, add --replace.`,
      );
    }
    return create(ctx, flags, repo);
  }
  if (!ctx.interactive) {
    await stopAtUnfinished(ctx);
    if (current) return setUp(ctx, flags, current, repo);
    if (saved) throw new IncompleteError(notVisible(saved));
    throw new MissingFlagError('--project <name or id>', 'or --create --name <name> --yes to make a new one');
  }

  const started = await unfinished(ctx);
  if (started) {
    if (await ctx.ui.confirm(`${unfinishedStory(started)} Use it?`, false)) return setUp(ctx, flags, started, repo);
    markCreating(ctx.root, 'vercel', undefined);
  }
  if (current) {
    const choice = await ctx.ui.select(`This clone uses the Vercel project ${current.name}.`, [
      { value: 'keep', label: `Keep ${current.name}` },
      { value: 'replace', label: 'Use a different project' },
    ]);
    if (choice === 'keep') return setUp(ctx, flags, current, repo);
  } else if (saved) {
    ctx.log(notVisible(saved));
  }
  return choose(ctx, flags, repo);
}

/** What is wrong with the saved project, or null when everything the step sets up is really there. */
async function problem(ctx: Context, saved: { projectId: string; orgId: string; name: string }): Promise<string | null> {
  const project = await ctx.vercel.findProject(saved.projectId, saved.orgId);
  if (!project) return notVisible(saved);
  const repo = readState(ctx.root).github?.repo;
  const link = await ctx.vercel.gitLink(project);
  if (!repo || !link || !isRepo(link, repo)) return `Vercel: ${project.name} is not connected to your recorded GitHub repo (it has ${link?.repo ?? 'none'}).`;
  if (wrongBranch(link)) return `Vercel: the production branch of ${project.name} is ${link.productionBranch}, not ${BRANCH}.`;
  if ((await ctx.vercel.deployHookUrl(project, HOOK, BRANCH)) === null) return `Vercel: ${project.name} has no deploy hook ${HOOK} for ${BRANCH}.`;
  const served = await siteUrls(ctx, project);
  const { siteUrl } = readState(ctx.root);
  return siteUrl !== undefined && served.includes(siteUrl) ? null : `Vercel: the saved site URL does not match a production domain of ${project.name}.`;
}

export const vercelStep: Step = {
  id: 'vercel',
  title: 'Vercel project',
  options: PROJECT_FLAGS,

  async detect(ctx): Promise<StepStatus> {
    const saved = readState(ctx.root).vercel;
    try {
      if (!saved) return 'todo';
      const found = await problem(ctx, saved);
      if (found === null) return 'done';
      ctx.log(found);
      return 'partial';
    } catch (error) {
      if (!(error instanceof ToolMissingError)) throw error;
      ctx.log(NOT_INSTALLED);
      return 'partial';
    }
  },

  async run(ctx, flags) {
    try {
      await withNameMasked(ctx, flags, (masked) => run(masked, flags));
    } catch (error) {
      if (error instanceof ToolMissingError) throw new IncompleteError(`${NOT_INSTALLED} Nothing was changed.`);
      throw error;
    }
  },
};
