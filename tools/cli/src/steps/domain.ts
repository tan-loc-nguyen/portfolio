// A custom domain and the way back to *.vercel.app: nothing but the attach happens before it is verified.
import { portfolioCommand } from '@portfolio/platform-tools/commands';
import { redact } from '@portfolio/platform-tools/run';
import { readState, writeState, type SetFor, type State } from '@portfolio/platform-tools/state';
import type { Supabase } from '@portfolio/platform-tools/supabase';
import type { VercelProject } from '@portfolio/platform-tools/vercel';
import { syncSiteOrigin } from '../origin';
import { CancelledError, confirmed, IncompleteError, MissingFlagError, UsageError, type Action, type Context, type Flags } from '../step';
import { compareWithMain } from '@portfolio/platform-tools/shipped';
import { checkBeforeDeploy, requireModelOnMain } from '../untested';
import { assertSiteBuilt, deployTargets, runDeploy } from './deploy';
import { paste } from './secrets';

const LOOK_MS = 20_000;
const DEFAULT_WAIT_MINUTES = 15;
const MAX_WAIT_MINUTES = 120;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const DOMAIN_RULE = 'a domain is a name like www.example.com, with no https://, path or port, and not a vercel.app one (--default goes back to that)';
const RELEASE_FIRST =
  'A domain serves one Vercel project at a time. If another project has it now (for example your old portfolio), remove it there first: that project, Settings, Domains. This never moves a domain away from another project.';

/** What only a person can do, said before anything is added. */
const dashboards = (names: string) =>
  [
    'What to do on the provider dashboards:',
    `  1. Vercel: if another project has ${names}, open that project, Settings, Domains, and remove it. Your site at that address is down from then until this finishes.`,
    '  2. DNS provider: keep its DNS page open. If a record has to be added or changed, it is shown next.',
    "  3. If your DNS provider can proxy traffic (Cloudflare's orange cloud), set these records to DNS only.",
  ].join('\n');

// second levels under which a two-letter country domain is registered, as in example.com.au
const SHARED_SECOND = ['co', 'com', 'net', 'org', 'edu', 'gov', 'ac'];

/** The other spelling of a site address, www.x for x and back; null for any other subdomain. */
export function counterpart(domain: string): string | null {
  if (domain.startsWith('www.')) return domain.slice(4).includes('.') ? domain.slice(4) : null;
  const labels = domain.split('.');
  const bare = labels.length === 2 || (labels.length === 3 && SHARED_SECOND.includes(labels[1]!) && labels[2]!.length === 2);
  return bare ? `www.${domain}` : null;
}

const byHand = (project: VercelProject, from: string, to: string) =>
  `To add it by hand: the project ${project.name}, Settings, Domains, add ${from} and set it to redirect permanently (308) to ${to}.`;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const usableDomain = (value: string) => (DOMAIN.test(value) && !value.endsWith('.vercel.app') ? value : null);

type Wanted = { domain: string } | { default: true } | undefined;

/** Checked before anything is read or called; nothing typed is repeated, as it may be a pasted secret. */
function readFlags(flags: Flags): { wanted: Wanted; minutes: number } {
  const { domain, wait } = flags;
  const useDefault = flags['default'] === true;
  if (domain !== undefined && useDefault) throw new UsageError('--domain adds your own domain and --default goes back to *.vercel.app: pass one of them. Nothing was done.');
  if (wait !== undefined && !(/^\d{1,3}$/.test(String(wait)) && Number(wait) <= MAX_WAIT_MINUTES)) {
    throw new UsageError(`--wait is how long to wait for the DNS, in whole minutes from 0 to ${MAX_WAIT_MINUTES}. Nothing was done.`);
  }
  const minutes = wait === undefined ? DEFAULT_WAIT_MINUTES : Number(wait);
  if (domain === undefined) return { wanted: useDefault ? { default: true } : undefined, minutes };
  const usable = usableDomain(String(domain).toLowerCase());
  if (!usable) throw new UsageError(`--domain cannot be used: ${DOMAIN_RULE}. Nothing was done.`);
  return { wanted: { domain: usable }, minutes };
}

async function choose(ctx: Context): Promise<Wanted> {
  if (!ctx.interactive) throw new MissingFlagError('--domain <name>', 'or --default to go back to *.vercel.app');
  const choice = await ctx.ui.select('Which address should your site have?', [
    { value: 'custom', label: 'My own domain' },
    { value: 'default', label: 'The free *.vercel.app address' },
    { value: 'back', label: 'Back' },
  ]);
  if (choice === 'back') return undefined;
  if (choice === 'default') return { default: true };
  const domain = usableDomain((await ctx.ui.text('Which domain? (for example www.example.com)', '')).trim().toLowerCase());
  if (!domain) throw new IncompleteError(`That cannot be used: ${DOMAIN_RULE}. Nothing was changed.`);
  return { domain };
}

/** Attaches the domain to the project, once. */
async function attach(ctx: Context, flags: Flags, project: VercelProject, domain: string): Promise<void> {
  if (await ctx.vercel.hasDomain(project, domain)) {
    ctx.log(`${domain} is already on the project ${project.name}: it is not added again.`);
    return;
  }
  ctx.log(RELEASE_FIRST, 'warn');
  const other = counterpart(domain);
  ctx.log(dashboards(other ? `${domain} or ${other}` : domain));
  const question = `Add ${domain} to the Vercel project ${project.name}?`;
  if (flags['yes'] === true) ctx.log(question);
  if (!(await confirmed(ctx, flags, question, false))) throw new IncompleteError('Nothing was changed.');
  try {
    await ctx.vercel.domainsAdd(project, domain);
  } catch (error) {
    // the reply can be lost after the domain was added
    if (!(await ctx.vercel.hasDomain(project, domain).catch(() => false))) {
      throw new IncompleteError(`${messageOf(error)}\n${RELEASE_FIRST}\nNothing else was changed.`);
    }
  }
}

/** Offers the other spelling as a redirect, so both reach the site. It never stops the switch; true when the redirect is there. */
async function attachRedirect(ctx: Context, flags: Flags, project: VercelProject, domain: string): Promise<boolean> {
  const other = counterpart(domain);
  if (!other) return false;
  try {
    const found = await ctx.vercel.domainEntry(project, other);
    if (found) {
      if (found.redirect?.toLowerCase() === domain) {
        ctx.log(`${other} already redirects to ${domain}.`, 'success');
        return true;
      }
      ctx.log(`${other} is on the project ${project.name}, but it does not redirect to ${domain}, so it was left as it is. In Settings, Domains, set it to redirect permanently (308) to ${domain}.`, 'warn');
      return false;
    }
    const question = `Also add ${other}, redirecting permanently (308) to ${domain}, so both addresses reach your site?`;
    if (flags['yes'] === true) ctx.log(question);
    if (!(await confirmed(ctx, flags, question, false))) {
      ctx.log(`${other} was not added. ${byHand(project, other, domain)}`);
      return false;
    }
    await ctx.vercel.addRedirect(project, other, domain);
    ctx.log(`${other} now redirects to ${domain}.`, 'success');
    return true;
  } catch (error) {
    if (error instanceof CancelledError || error instanceof UsageError) throw error;
    ctx.log(`The redirect for ${other} could not be set up (${messageOf(error)}). ${byHand(project, other, domain)}`, 'warn');
    return false;
  }
}

/** One look at the redirecting name's DNS: shown when it is not there yet, never waited for. */
async function checkRedirectDns(ctx: Context, project: VercelProject, other: string): Promise<void> {
  const result = await ctx.vercel.domainsVerify(project, other).catch(() => null);
  if (result && !result.ok) ctx.log(`${other} still needs its DNS records. It redirects once they are in place:\n${result.details}`, 'warn');
}

/** Resolves once the domain is verified and its DNS points at Vercel. */
async function waitForDns(ctx: Context, project: VercelProject, domain: string, minutes: number, siteUrl: string): Promise<void> {
  const looks = Math.floor((minutes * 60_000) / LOOK_MS);
  let shown = '';
  for (let look = 0; ; look++) {
    let failure = '';
    try {
      const result = await ctx.vercel.domainsVerify(project, domain);
      if (result.ok) return void ctx.log(`${domain} is verified.`, 'success');
      if (result.details !== shown) ctx.log((shown = result.details));
    } catch (error) {
      // the first look shows whether looking works at all; later ones may meet a passing network fault
      if (look === 0) throw error;
      failure = ` The last look failed: ${messageOf(error)}.`;
    }
    if (look >= looks) {
      throw new IncompleteError(
        `${domain} is not verified yet.${failure} Nothing else was changed: your site still uses ${siteUrl}. When the DNS records are in place (that can take hours), ${ctx.interactive ? 'choose Settings, Domain, again' : `run \`${portfolioCommand('domain', '--domain', domain)}\` again`}.`,
      );
    }
    if (look === 0) ctx.log(`Add the records above at your DNS provider (DNS only, no proxy). Looking again every ${LOOK_MS / 1000} s for up to ${minutes} min. Ctrl+C stops; running this again carries on and adds nothing twice.`);
    await ctx.task('Waiting for the DNS', () => ctx.sleep(LOOK_MS), { quiet: true });
  }
}

const isAppDomain = (name: string) => DOMAIN.test(name.toLowerCase()) && name.toLowerCase().endsWith('.vercel.app');

async function appAddress(ctx: Context, project: VercelProject): Promise<string> {
  const found = (await ctx.vercel.productionDomains(project)).find(isAppDomain);
  if (!found) {
    throw new IncompleteError(`The project ${project.name} has no vercel.app domain. Add one in the Vercel dashboard (project ${project.name}, Settings, Domains), then run this again. Nothing was changed.`);
  }
  ctx.log(`Your own domain stays attached to the Vercel project ${project.name}. To use it somewhere else, remove it there (Settings, Domains).`);
  return `https://${found.toLowerCase()}`;
}

/** An undefined value is left out of the JSON, which removes the key. */
const secretsWith = (ctx: Context, patch: { setFor: SetFor | undefined; switching: SetFor | undefined }) =>
  ({ ...readState(ctx.root).secrets, ...patch }) as NonNullable<State['secrets']>;

/** The three writes. While they may disagree the secrets record is set aside, so that nothing deploys on it. */
async function writeAddress(ctx: Context, url: string, { repo, ref, project, management }: Targets): Promise<void> {
  const { secrets } = readState(ctx.root);
  // deployTargets has shown that one of the two agrees with this clone
  const before = (secrets?.setFor ?? secrets?.switching)!;
  // set aside only once the writes start: a check that fails before them leaves the three agreeing
  const setAside = () => writeState(ctx.root, { secrets: secretsWith(ctx, { setFor: undefined, switching: before }) });
  await syncSiteOrigin(url, { github: ctx.github, vercel: ctx.vercel, supabase: management, repo, project, ref }, setAside);
  writeState(ctx.root, { siteUrl: url, secrets: secretsWith(ctx, { setFor: { ...before, siteUrl: url }, switching: undefined }) });
}

type Targets = { repo: string; ref: string; project: VercelProject; management: Supabase };

/** The warning before this deployment, then the three writes, then the redeploy. */
async function switchSite(ctx: Context, flags: Flags, url: string, targets: Targets): Promise<void> {
  const { active } = await checkBeforeDeploy(ctx, 'The site address was not changed.');
  const question = `Switch your site to ${url}? This writes SITE_URL on GitHub and Vercel and ALLOWED_ORIGINS on the chat function (from then on the chat answers only ${url}), then starts the Deploy workflow.`;
  if (flags['yes'] === true) ctx.log(question);
  if (!(await confirmed(ctx, flags, question, false))) throw new IncompleteError('The site address was not changed.');
  await writeAddress(ctx, url, targets);
  try {
    await assertSiteBuilt(ctx, active, await runDeploy(ctx, targets.repo));
  } catch (error) {
    throw new IncompleteError(`${messageOf(error)}\nThe address is already switched to ${url} in all three places; the site follows with the next good deploy: \`${portfolioCommand('deploy')}\`.`);
  }
  ctx.log(`Live: ${url}`, 'success');
}

async function run(ctx: Context, flags: Flags, known: string[]): Promise<void> {
  const read = readFlags(flags);
  const { supabase, vercel } = readState(ctx.root);
  const first = (step: string) => new IncompleteError(`The domain is set on your own projects: run \`${portfolioCommand(step)}\` first. Nothing was changed.`);
  if (!supabase) throw first('supabase');
  if (!vercel) throw first('vercel');
  const { repo, siteUrl } = await deployTargets(ctx, { finishingSwitch: true });
  const wanted = read.wanted ?? (await choose(ctx));
  if (!wanted) return;
  // asked now too: not after a long wait for the DNS
  await requireModelOnMain(ctx, () => compareWithMain(ctx.git, repo, { root: ctx.root, github: ctx.github }), 'Nothing was changed.');
  const project = await ctx.vercel.findProject(vercel.projectId, vercel.orgId);
  if (!project) throw new IncompleteError(`This login cannot see the Vercel project ${vercel.name}: run \`${portfolioCommand('vercel')}\`. Nothing was changed.`);

  // asked for and tried now: a wrong token must not turn up after a long wait for the DNS
  const token = await paste(ctx, known, 'SUPABASE_ACCESS_TOKEN', 'Supabase access token from https://supabase.com/dashboard/account/tokens (for this run only: it writes ALLOWED_ORIGINS on the chat function)');
  const management = ctx.supabaseApi(token);
  await management.poolerHost(supabase.ref).catch((error: unknown) => {
    throw new IncompleteError(`${messageOf(error)}\nThe access token has to be able to manage ${supabase.name} (${supabase.ref}). Nothing was changed.`);
  });

  let url: string;
  let other: string | null = null;
  if ('domain' in wanted) {
    await attach(ctx, flags, project, wanted.domain);
    // before the wait, so both names' DNS records can be set in one visit
    if (await attachRedirect(ctx, flags, project, wanted.domain)) other = counterpart(wanted.domain);
    await waitForDns(ctx, project, wanted.domain, read.minutes, siteUrl);
    if (other) await checkRedirectDns(ctx, project, other);
    url = `https://${wanted.domain}`;
  } else {
    url = await appAddress(ctx, project);
  }
  await switchSite(ctx, flags, url, { repo, ref: supabase.ref, project, management });
  if (!('domain' in wanted)) return;
  ctx.log(
    [
      `Check both addresses: ${url}${other ? ` and https://${other} (it should end on the first)` : ''}. Then ask the chat one question: it answers only on ${url}.`,
      `To go back: remove the domain from the project ${project.name} (Settings, Domains), add it where it was before, then run the Domain entry again with the free vercel.app address.`,
    ].join('\n'),
  );
}

export const domainAction: Action = {
  id: 'domain',
  title: 'Site address',
  options: { domain: { type: 'string' }, default: { type: 'boolean' }, wait: { type: 'string' } },
  async run(ctx, flags) {
    const known: string[] = [];
    try {
      await run(ctx, flags, known);
    } catch (error) {
      // a CLI or an API can quote the token in a call that did not carry it
      if (error instanceof Error) error.message = redact(error.message, known);
      throw error;
    }
  },
};
