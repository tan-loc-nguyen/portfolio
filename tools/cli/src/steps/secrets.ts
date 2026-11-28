// Every production secret, taken from a hidden paste, a generator or your own projects. A value stays in memory and travels
// on stdin or in a request body: it is never printed, written to a file or put in a command's arguments.
import { randomBytes } from 'node:crypto';
import { PROVIDER_KEY_NAMES } from '@portfolio/corpus-tools/eval-keys';
import { providerKeyName } from '@portfolio/env-tools/sync';
import { portfolioCommand } from '@portfolio/platform-tools/commands';
import { redact, ToolMissingError } from '@portfolio/platform-tools/run';
import { compareWithMain } from '@portfolio/platform-tools/shipped';
import { readState, writeState, type SetFor, type State } from '@portfolio/platform-tools/state';
import { assertRepoName, assertSiteOrigin, siteOriginWrites, writeInOrder, type Write } from '../origin';
import { explainKey } from '../keyHelp';
import { confirmed, IncompleteError, UsageError, type Context, type Flags, type Step, type StepStatus } from '../step';
import { printWarnings, waitForPush } from '../untested';

const ENVIRONMENT = 'production';
export const GITHUB_SECRETS = [
  'SUPABASE_ACCESS_TOKEN', 'SUPABASE_PROJECT_REF', 'SUPABASE_DB_PASSWORD', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY',
  'VERCEL_TOKEN', 'VERCEL_ORG_ID', 'VERCEL_PROJECT_ID',
];
export const GITHUB_VARIABLES = ['SITE_URL', 'SUPABASE_POOLER_HOST'];
export const VERCEL_VARIABLES = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SITE_URL'];
export const functionSecrets = (providerKey: string) => [providerKey, 'IP_HASH_SALT', 'ALLOWED_ORIGINS'];
/** The ones you paste, or that are generated once: only these are ever kept. The rest come from your projects. */
export const replaceable = (providerKey: string) =>['SUPABASE_ACCESS_TOKEN', 'VERCEL_TOKEN', 'SUPABASE_DB_PASSWORD', providerKey, 'IP_HASH_SALT'];

const PRIVATE_REPO =
  'On GitHub Free a private repo has no environments, environment secrets or environment variables, and the deploy secrets all go into one. A private repo needs GitHub Pro or Team: upgrade, or make the repo public (first check that no private data or key is anywhere in its history).';

const sameText = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** The chat key of every provider: after a change of provider, the old one's key is still on the function. */
const PROVIDER_KEYS = Object.values(PROVIDER_KEY_NAMES).map((names) => names.chat);
const notReplaced = (name: string) => `${name} was NOT replaced: run again with --replace ${name} (or pick Replace); otherwise the old value is kept.`;
/** A reminder that stops nothing, in the order that is safe: main may run on the old key until the new model.yaml is deployed. */
const oldKeyNotice = (name: string) =>
  `REMINDER: a replacement of ${name} was asked for and never happened, and the chat provider has changed since, so this step no longer writes it: the old value is still on the chat function. First push content/assistant/model.yaml and let the deploy finish, because GitHub's main may still use that key until then. Only then revoke the key where it was made and delete ${name} from the function's secrets (Supabase dashboard, Edge Functions, Secrets). This reminder comes back on every run of this step until it is no longer listed there.`;

/** A record counts only for the repo it was made in: another repo's secrets are other values. */
const ofRepo = <T extends { repo: string }>(record: T | undefined, repo: string) => (record && sameText(record.repo, repo) ? record : undefined);

const ON_GITHUB = ['SUPABASE_ACCESS_TOKEN', 'VERCEL_TOKEN', 'SUPABASE_DB_PASSWORD'];
/** Where `name`'s value is in the clone's setup as it is now. */
const placeOf = (name: string, { github, supabase }: State) => (ON_GITHUB.includes(name) ? github?.repo.toLowerCase() : supabase?.ref);

/** Whether the replacement asked for concerns the projects picked now; with no place on record, it counts everywhere. */
function concerns(name: string, state: State): boolean {
  const at = state.secrets?.replacingAt?.[name] ?? [];
  const place = placeOf(name, state);
  return at.length === 0 || place === undefined || at.includes(place);
}

/** The replacements on record that still matter: of a secret this setup uses, or of the key of a provider the chat has left. */
const used = (state: State, providerKey: string) => (state.secrets?.replacing ?? []).filter((name) => replaceable(providerKey).includes(name) || PROVIDER_KEYS.includes(name));

/** Those asked for here, on this repo and project. */
const recorded = (state: State, providerKey: string) => used(state, providerKey).filter((name) => concerns(name, state));

/** Of those, the ones this step can still make: while one is outstanding the step is not done. */
const unfinished = (state: State, providerKey: string) => recorded(state, providerKey).filter((name) => replaceable(providerKey).includes(name));

/** The rest: the key of a provider the chat has left, which this step no longer writes. It is only a reminder. */
const leftBehind = (state: State, providerKey: string) => recorded(state, providerKey).filter((name) => !replaceable(providerKey).includes(name));

/** The record once `pending` is what is outstanding here: one asked for on another repo or project stays as it was. */
function outstandingAfter(state: State, providerKey: string, pending: ReadonlySet<string>): Pick<Secrets, 'replacing' | 'replacingAt'> {
  const names: string[] = [];
  const places: Record<string, string[]> = {};
  for (const name of new Set([...used(state, providerKey), ...pending])) {
    const before = state.secrets?.replacingAt?.[name] ?? [];
    const place = placeOf(name, state);
    const elsewhere = before.filter((other) => other !== place);
    let at: string[] | undefined;
    if (pending.has(name)) at = place === undefined ? before : [...elsewhere, place];
    else if (!concerns(name, state)) at = before;
    // settled here; it may still be asked for somewhere else
    else if (elsewhere.length > 0 && place !== undefined) at = elsewhere;
    if (at === undefined) continue;
    names.push(name);
    if (at.length > 0) places[name] = at;
  }
  // an undefined value is left out of the JSON, which removes the key
  return { replacing: names.length > 0 ? names : undefined, replacingAt: Object.keys(places).length > 0 ? places : undefined } as Pick<Secrets, 'replacing' | 'replacingAt'>;
}

type Rule = { read(raw: string): string; valid(value: string): boolean; text: string };
const TOKEN: Rule = { read: (raw) => raw.trim(), valid: (value) => /^[\x21-\x7e]+$/.test(value), text: 'it must be one line without spaces' };
// spaces can be part of a password set in the dashboard
const PASSWORD: Rule = { read: (raw) => raw, valid: (value) => value.trim() !== '' && !/\p{Cc}/u.test(value), text: 'it must be one line and not empty' };

/** A hidden paste at a terminal, else the environment variable of that name: a flag would stay in the shell history. */
export async function paste(ctx: Context, known: string[], name: string, what: string, rule: Rule = TOKEN): Promise<string> {
  const take = (value: string) => {
    known.push(value);
    return value;
  };
  if (!ctx.interactive) {
    const value = rule.read(ctx.env[name] ?? '');
    if (value.trim() === '') {
      throw new UsageError(`missing the environment variable ${name}: this command never asks, even in a terminal, so it reads it from there, never from a flag. To paste it at a hidden prompt instead, run \`${portfolioCommand()}\` and use the menu. It is the ${what}. No secret or variable was written.`);
    }
    if (!rule.valid(value)) throw new UsageError(`the environment variable ${name} cannot be used: ${rule.text}. Its value is not shown. No secret or variable was written.`);
    ctx.log(`${name}: taken from your environment.`);
    return take(value);
  }
  explainKey(ctx, name);
  for (;;) {
    const value = rule.read(await ctx.ui.password(`${name}: paste the ${what} (hidden)`));
    if (rule.valid(value)) return take(value);
    ctx.log(`That cannot be used: ${rule.text}.`);
  }
}

/** Whether a secret that is already set gets a new value. --replace says so; without a terminal nothing else does, never --yes. */
async function replaces(ctx: Context, replace: Set<string>, name: string, question: string): Promise<boolean> {
  // a name given is not asked about again: Keep, offered first, would settle the rotation that was just asked for
  if (replace.has(name) || !ctx.interactive) return replace.has(name);
  return (await ctx.ui.select(question, [{ value: 'keep', label: `Keep ${name}` }, { value: 'replace', label: 'Replace it' }])) === 'replace';
}

function parseReplace(flags: Flags, providerKey: string): Set<string> {
  const given = flags['replace'];
  if (typeof given !== 'string') return new Set();
  const names = given.split(',').map((name) => name.trim());
  const allowed = replaceable(providerKey);
  // what was given is not repeated: someone may have put the secret itself there
  if (names.some((name) => !allowed.includes(name))) {
    throw new UsageError(`--replace takes names, separated by commas, out of ${allowed.join(', ')}. The new values come from the environment variables of the same names (IP_HASH_SALT is generated). Nothing was done.`);
  }
  return new Set(names);
}

/** What the secrets are for, from the earlier steps. */
function targets(ctx: Context) {
  const { github, supabase, vercel, siteUrl } = readState(ctx.root);
  const first = (step: string) => new IncompleteError(`The secrets are set on your own projects: run \`${portfolioCommand(step)}\` first. Nothing was changed.`);
  if (!github) throw first('github');
  if (!supabase) throw first('supabase');
  if (!vercel || !siteUrl) throw first('vercel');
  assertSiteOrigin(siteUrl);
  return { repo: github.repo, supabase, vercel, siteUrl };
}

export function report(ctx: Context, where: string, names: string[], present: string[]): void {
  const list = (set: boolean) => names.filter((name) => present.includes(name) === set).join(', ') || 'none';
  ctx.log(`${where}\n  set: ${list(true)}\n  missing: ${list(false)}`);
}

/** The new database password, or null to keep the one on GitHub. */
async function databasePassword(
  ctx: Context, known: string[], replace: Set<string>, target: { repo: string; ref: string; name: string }, set: boolean, before: string, replacingSaved: () => void,
): Promise<string | null> {
  const name = 'SUPABASE_DB_PASSWORD';
  const handoff = ctx.handoff.dbPassword;
  if (handoff?.ref === target.ref) {
    if (set) replacingSaved();
    ctx.log(`${name}: using the password of the project this run created${set ? ', in place of the one on GitHub' : ''}.`);
    known.push(handoff.value);
    return handoff.value;
  }
  const record = ofRepo(readState(ctx.root).secrets?.dbPasswordFor, target.repo);
  const stale = set && record !== undefined && record.ref !== target.ref;
  if (set && !stale && !(await replaces(ctx, replace, name, `${before}${name} is set on GitHub, which never shows it. Keep it only if it is the password of ${target.name} (${target.ref}).`))) {
    if (!ctx.interactive && !record) {
      ctx.log(`WARNING: ${name} on GitHub is kept without being verified: nothing on record says it is the password of ${target.name} (${target.ref}). If the deploy cannot log in to the database, run again with --replace ${name}.`);
    }
    return null;
  }
  if (stale) {
    const why = 'The database password on GitHub was saved for another project, or a write of it did not finish, so it is not kept.';
    if (!ctx.interactive && !replace.has(name)) {
      throw new UsageError(`${why} To replace it, set the environment variable ${name} and add --replace ${name}. No secret or variable was written.`);
    }
    ctx.log(why);
  }
  if (set) replacingSaved();
  const what = `database password of ${target.name}; reset a forgotten one at https://supabase.com/dashboard/project/${target.ref}/database/settings`;
  return paste(ctx, known, name, what, PASSWORD);
}

type Secrets = NonNullable<State['secrets']>;
type Records = Pick<Secrets, 'dbPasswordFor' | 'accessTokenFor' | 'vercelTokenFor'>;

function remember(ctx: Context, patch: Records & Pick<Secrets, 'replacing' | 'replacingAt'> & { setFor?: SetFor | undefined; switching?: undefined }): void {
  // an undefined value is left out of the JSON, which removes the key
  writeState(ctx.root, { secrets: { ...readState(ctx.root).secrets, ...patch } as Secrets });
}

/** Saved as soon as a replacement is asked for: a run that stops anywhere after this must not forget it. It only adds. */
function noteReplacing(ctx: Context, providerKey: string, names: Iterable<string>): void {
  const state = readState(ctx.root);
  remember(ctx, outstandingAfter(state, providerKey, new Set([...recorded(state, providerKey), ...names])));
}

/** The names on the GitHub environment, which is made here if missing: so a repo that cannot have one stops before any paste. */
async function openEnvironment(ctx: Context, flags: Flags, repo: string, isPrivate: boolean): Promise<string[]> {
  const stop = (what: string) => (error: unknown) => {
    throw new IncompleteError(`${what} of ${repo}: ${message(error)}\n${isPrivate ? PRIVATE_REPO : 'It needs admin rights on the repo.'}\nNo secret or variable was written.`);
  };
  if (await ctx.github.hasEnvironment(repo, ENVIRONMENT).catch(stop(`Could not look for the GitHub environment ${ENVIRONMENT}`))) {
    return ctx.github.listSecretNames(repo, ENVIRONMENT).catch(stop(`Could not list the secrets of the GitHub environment ${ENVIRONMENT}`));
  }
  const plan = `Create the GitHub environment ${ENVIRONMENT} on ${repo}, where the deploy secrets go?`;
  if (flags['yes'] === true) ctx.log(plan);
  if (!(await confirmed(ctx, flags, plan, false))) throw new IncompleteError('Nothing was changed.');
  await ctx.github.ensureEnvironment(repo, ENVIRONMENT).catch(stop(`Could not create the GitHub environment ${ENVIRONMENT}`));
  ctx.log(`Created the GitHub environment ${ENVIRONMENT}.`);
  return [];
}

async function setSecrets(ctx: Context, flags: Flags, known: string[]): Promise<void> {
  const providerKey = providerKeyName(ctx.root);
  // a CLI started below inherits these, and could quote one in an error
  known.push(...replaceable(providerKey).map((name) => ctx.env[name] ?? '').filter((value) => value.trim() !== ''));
  const replace = parseReplace(flags, providerKey);
  // before anything that can fail
  if (replace.size > 0) noteReplacing(ctx, providerKey, replace);
  const target = targets(ctx);
  const { repo, siteUrl } = target;
  const { ref, name: supabaseName } = target.supabase;

  // only reads until the summary is confirmed; Vercel first, as its CLI is the one that can be missing
  const reading = <T>(read: () => Promise<T>) => ctx.task('Reading what your projects already have', read, { quiet: true });
  const project = await reading(() => ctx.vercel.findProject(target.vercel.projectId, target.vercel.orgId));
  if (!project) throw new IncompleteError(`This login cannot see the Vercel project ${target.vercel.name}: run \`${portfolioCommand('vercel')}\`. Nothing was changed.`);
  const onVercel = await reading(() => ctx.vercel.envNames(project));
  const found = await reading(() => ctx.github.findRepo(repo));
  if (found) assertRepoName(found, repo);
  if (!found?.canAdminister) {
    throw new IncompleteError(`Your GitHub login has no admin rights on ${repo}, or cannot see it. Setting its production environment and secrets needs them. Nothing was changed.`);
  }
  const isPrivate = sameText(found.visibility, 'private');
  if (isPrivate) ctx.log(`${repo} is private. ${PRIVATE_REPO}`);
  const onFunction = await reading(() => ctx.supabase.listFunctionSecretNames(ref));
  const keys = await reading(() => ctx.supabase.apiKeys(ref));
  known.push(keys.serviceRoleKey);
  // the one write before the summary: it holds nothing yet
  const onGithub = await openEnvironment(ctx, flags, repo, isPrivate);

  const atStart = readState(ctx.root);
  const waiting = recorded(atStart, providerKey);
  const stillSet = waiting.filter((name) => onGithub.includes(name) || onFunction.includes(name));
  // nothing old can be kept under a name no platform lists: said only of the repo and project it was asked for on
  if (stillSet.length < waiting.length) remember(ctx, outstandingAfter(atStart, providerKey, new Set(stillSet)));
  for (const name of used(atStart, providerKey).filter((other) => !concerns(other, atStart))) {
    ctx.log(`WARNING: a replacement of ${name} asked for on ${atStart.secrets?.replacingAt?.[name]?.join(', ')} did not finish, so the old value may still be there. Revoke it where it was made. It stays on record until a run of this step on that repo or project settles it.`);
  }

  report(ctx, `GitHub secrets (${repo}, environment ${ENVIRONMENT}):`, GITHUB_SECRETS, onGithub);
  report(ctx, `Vercel variables (${project.name}, production):`, VERCEL_VARIABLES, onVercel);
  report(ctx, `Chat function secrets (${supabaseName}, ${ref}):`, functionSecrets(providerKey), onFunction);
  ctx.log('What comes from your projects (their ids, URL, service key and the site address) is written every time: a saved value cannot be read back, so it could still name an old project.');

  const accessToken = await paste(ctx, known, 'SUPABASE_ACCESS_TOKEN', 'Supabase access token from https://supabase.com/dashboard/account/tokens, which this step also uses for its own calls');
  const management = ctx.supabaseApi(accessToken);
  // the first use of the token, so a wrong one stops here
  const poolerHost = await management.poolerHost(ref).catch((error: unknown) => {
    throw new IncompleteError(`${message(error)}\nThe access token has to be able to manage ${supabaseName} (${ref}). No secret or variable was written.`);
  });

  const records = readState(ctx.root).secrets;
  const accessRecord = ofRepo(records?.accessTokenFor, repo);
  const accessMoved = accessRecord && accessRecord.ref !== ref
    ? `SUPABASE_ACCESS_TOKEN on GitHub was saved for another Supabase project (${accessRecord.ref}): keep it only if it can manage ${supabaseName}.`
    : undefined;
  const vercelRecord = ofRepo(records?.vercelTokenFor, repo);
  const vercelMoved = vercelRecord && (vercelRecord.orgId !== project.orgId || vercelRecord.projectId !== project.projectId)
    ? `VERCEL_TOKEN on GitHub was saved for another Vercel project or team: keep it only if it can reach ${project.name}.`
    : undefined;
  /** What each secret is for, once it is written or a person keeps it. */
  const isFor: Record<string, Records> = {
    SUPABASE_DB_PASSWORD: { dbPasswordFor: { repo, ref } },
    SUPABASE_ACCESS_TOKEN: { accessTokenFor: { repo, ref } },
    VERCEL_TOKEN: { vercelTokenFor: { repo, orgId: project.orgId, projectId: project.projectId } },
  };

  const replaced: string[] = [];
  const kept: string[] = [];
  const pending = new Set(unfinished(readState(ctx.root), providerKey));
  // still listed on the function: kept on record, and said at the end
  const oldKeys = leftBehind(readState(ctx.root), providerKey);
  const outstanding = () => outstandingAfter(readState(ctx.root), providerKey, new Set([...pending, ...oldKeys]));
  let vouched: Records = {};
  const before = (name: string) => (pending.has(name) ? `An earlier replacement of ${name} did not finish, so the old value may still be there. ` : '');
  /** Notes what happens to a secret that was already set. Only a person's Keep settles an unfinished replacement. */
  const decide = (name: string, replacing: boolean) => {
    (replacing ? replaced : kept).push(name);
    if (replacing) {
      pending.add(name);
      noteReplacing(ctx, providerKey, [name]);
    } else if (ctx.interactive) {
      pending.delete(name);
      vouched = { ...vouched, ...isFor[name] };
    }
  };
  /** True when `name` gets a new value: it is missing, or is to be replaced. `moved`: why a kept one may no longer work. */
  const wants = async (name: string, present: string[], question: string, moved?: string) => {
    if (!present.includes(name)) return true;
    const yes = await replaces(ctx, replace, name, `${before(name)}${moved ? `${moved} ` : ''}${question}`);
    // a person has read it in the question
    if (!yes && moved && !ctx.interactive) ctx.log(`WARNING: ${moved}`);
    decide(name, yes);
    return yes;
  };

  const writeAccessToken = await wants('SUPABASE_ACCESS_TOKEN', onGithub, 'SUPABASE_ACCESS_TOKEN is set on GitHub. Keep it, or replace it with the one you just gave?', accessMoved);
  const vercelToken = (await wants('VERCEL_TOKEN', onGithub, 'VERCEL_TOKEN is set on GitHub.', vercelMoved))
    ? await paste(ctx, known, 'VERCEL_TOKEN', 'Vercel token from https://vercel.com/account/tokens, with access to the team of your project')
    : null;
  const hasPassword = onGithub.includes('SUPABASE_DB_PASSWORD');
  const dbPassword = await databasePassword(
    ctx, known, replace, { repo, ref, name: supabaseName }, hasPassword, before('SUPABASE_DB_PASSWORD'), () => decide('SUPABASE_DB_PASSWORD', true),
  );
  if (hasPassword && dbPassword === null) decide('SUPABASE_DB_PASSWORD', false);
  const providerValue = (await wants(providerKey, onFunction, `${providerKey} is set on the chat function.`))
    ? await paste(ctx, known, providerKey, 'provider key the live chat pays with (use one made for production)')
    : null;
  const saltNotice = "A new one restarts every visitor's rate limit.";
  // replaced by name, it is not asked about, and the question is what says this
  if (replace.has('IP_HASH_SALT') && onFunction.includes('IP_HASH_SALT')) ctx.log(`IP_HASH_SALT is replaced, as asked. ${saltNotice}`);
  const salt = (await wants('IP_HASH_SALT', onFunction, `IP_HASH_SALT is set on the chat function. ${saltNotice}`))
    ? randomBytes(32).toString('base64url')
    : null;
  if (salt !== null) known.push(salt);

  const plan = `This writes your production settings to the GitHub repo ${repo}, the Vercel project ${project.name} and the Supabase project ${supabaseName} (${ref}), and the live chat follows at once. With all of them set, every push to ${repo} main that passes CI deploys. Replaced: ${replaced.join(', ') || 'none'}. Kept: ${kept.join(', ') || 'none'}.`;
  if (flags['yes'] === true) ctx.log(plan);
  if (!(await confirmed(ctx, flags, `${plan} Write them?`, false))) throw new IncompleteError('No secret or variable was written.');

  // from here the platforms can hold a mix, so no earlier finished run describes them any more
  remember(ctx, { ...vouched, ...outstanding(), setFor: undefined, switching: undefined });

  /** A write of secrets that a later run may keep: once it arrives, their replacement is settled and recorded. */
  const arriving = ({ what, run }: Write, names: string[]): Write => ({
    what,
    async run() {
      await run();
      for (const name of names) {
        pending.delete(name);
        remember(ctx, { ...isFor[name], ...outstanding() });
      }
    },
  });
  const githubSecret = (name: string, value: string | null): Write[] =>
    value === null ? [] : [arriving({ what: `the GitHub secret ${name}`, run: () => ctx.github.setSecret(repo, ENVIRONMENT, name, value) }, [name])];
  const passwordWrite = githubSecret('SUPABASE_DB_PASSWORD', dbPassword).map(({ what, run }) => ({
    what,
    async run() {
      // until the reply arrives, GitHub may hold either password
      remember(ctx, { dbPasswordFor: { repo, ref: '' } });
      await run();
      // a later run in this process must not put it back over one set since
      if (ctx.handoff.dbPassword?.ref === ref) delete ctx.handoff.dbPassword;
    },
  }));
  const functionValues = { ...(providerValue !== null && { [providerKey]: providerValue }), ...(salt !== null && { IP_HASH_SALT: salt }) };
  const functionNames = Object.keys(functionValues);

  await writeInOrder(
    [
      ...githubSecret('SUPABASE_ACCESS_TOKEN', writeAccessToken ? accessToken : null),
      ...githubSecret('SUPABASE_PROJECT_REF', ref),
      ...passwordWrite,
      ...githubSecret('SUPABASE_URL', keys.url),
      ...githubSecret('SUPABASE_SERVICE_ROLE_KEY', keys.serviceRoleKey),
      ...githubSecret('VERCEL_TOKEN', vercelToken),
      ...githubSecret('VERCEL_ORG_ID', project.orgId),
      ...githubSecret('VERCEL_PROJECT_ID', project.projectId),
      { what: 'the GitHub variable SUPABASE_POOLER_HOST', run: () => ctx.github.setVariable(repo, ENVIRONMENT, 'SUPABASE_POOLER_HOST', poolerHost) },
      { what: 'the Vercel variable SUPABASE_URL', run: () => ctx.vercel.envAdd(project, 'SUPABASE_URL', keys.url, { sensitive: false }) },
      { what: 'the Vercel variable SUPABASE_SERVICE_ROLE_KEY', run: () => ctx.vercel.envAdd(project, 'SUPABASE_SERVICE_ROLE_KEY', keys.serviceRoleKey, { sensitive: true }) },
      ...(functionNames.length === 0
        ? []
        : [arriving({ what: `the function secrets ${functionNames.join(' and ')}`, run: () => management.setFunctionSecrets(ref, functionValues) }, functionNames)]),
      ...siteOriginWrites(siteUrl, { github: ctx.github, vercel: ctx.vercel, supabase: management, repo, project, ref }),
    ],
    () =>
      [
        'The one that failed may or may not have gone through. Run this step again: secrets already set can be kept, so it needs only the missing ones (and the Supabase access token it works with), and it writes what comes from your projects again.',
        ...[...pending].map(notReplaced),
      ].join('\n'),
  );

  remember(ctx, { setFor: { repo, ref, projectId: project.projectId, siteUrl } });
  // kept without a person saying so: the step is not done while a replacement they asked for is outstanding
  if (pending.size > 0) throw new IncompleteError(`Everything else is written.\n${[...pending].map(notReplaced).join('\n')}`);
  ctx.log('Your production settings are written. Vercel uses its new values from the next deployment.');
  // only now is a changed model.yaml safe to push: the function has its provider's key
  const main = await waitForPush(ctx, () => compareWithMain(ctx.git, repo, { root: ctx.root, github: ctx.github }));
  if (main.stop !== null) {
    if (!ctx.interactive) ctx.log(main.stop);
  } else if (main.warnings.length > 0) {
    // with none, the printer would give its all-clear, which is about more than main
    printWarnings(ctx, main.warnings);
    if (main.unchecked !== undefined) ctx.log(main.unchecked);
  }
  // last, after the push it has to wait for
  for (const name of oldKeys) ctx.log(oldKeyNotice(name));
}

/** The names a finished run set that a platform no longer lists. */
async function missingNames(ctx: Context, repo: string, vercel: NonNullable<State['vercel']>, ref: string): Promise<string[]> {
  const without = (names: string[], present: string[]) => names.filter((name) => !present.includes(name));
  return [
    ...without(VERCEL_VARIABLES, await ctx.vercel.envNames(vercel)).map((name) => `${name} on Vercel`),
    ...without(GITHUB_SECRETS, await ctx.github.listSecretNames(repo, ENVIRONMENT)).map((name) => `${name} on GitHub`),
    ...without(functionSecrets(providerKeyName(ctx.root)), await ctx.supabase.listFunctionSecretNames(ref)).map((name) => `${name} on the chat function`),
  ];
}

export const secretsStep: Step = {
  id: 'secrets',
  title: 'Secrets',
  options: { replace: { type: 'string' } },

  async detect(ctx): Promise<StepStatus> {
    const { github, supabase, vercel, siteUrl, secrets } = readState(ctx.root);
    // a platform lists names only, so without a finished run on record nothing says which project a value is for
    if (!secrets?.setFor) return secrets ? 'partial' : 'todo';
    const { setFor } = secrets;
    const waiting = unfinished(readState(ctx.root), providerKeyName(ctx.root));
    if (waiting.length > 0) {
      ctx.log(`Secrets: the replacement of ${waiting.join(', ')} did not finish.`);
      return 'partial';
    }
    if (!vercel || setFor.repo !== github?.repo || setFor.ref !== supabase?.ref || setFor.projectId !== vercel.projectId || setFor.siteUrl !== siteUrl) {
      ctx.log('Secrets: your projects or your site address changed since they were set.');
      return 'partial';
    }
    try {
      const missing = await missingNames(ctx, setFor.repo, vercel, setFor.ref);
      if (missing.length === 0) return 'done';
      ctx.log(`Secrets: missing ${missing.join(', ')}.`);
    } catch (error) {
      if (!(error instanceof ToolMissingError)) throw error;
      ctx.log(error.message);
    }
    return 'partial';
  },

  async run(ctx, flags) {
    const known: string[] = [];
    try {
      await setSecrets(ctx, flags, known);
    } catch (error) {
      // a CLI or an API can quote a value in a call that did not carry it, which the runner cannot know to hide
      if (error instanceof Error) {
        error.message = redact(error.message, known);
        if (error.stack) error.stack = redact(error.stack, known);
      }
      if (error instanceof ToolMissingError) {
        throw new IncompleteError(`${error.message}. If it is still missing, your copy does not include it yet: get the latest version of the project. Nothing was changed.`);
      }
      throw error;
    }
  },
};
