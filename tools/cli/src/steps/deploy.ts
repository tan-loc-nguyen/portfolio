// The first deploy and "Deploy now": the warnings first, then the Deploy workflow, and an honest account of how it ended.
import { resolveTarget } from '@portfolio/corpus-tools/target';
import { forForker, portfolioCommand } from '@portfolio/platform-tools/commands';
import { runUrl } from '@portfolio/platform-tools/github';
import { redact } from '@portfolio/platform-tools/run';
import { originCheck } from '@portfolio/platform-tools/shipped';
import { readState, type SetFor, type State } from '@portfolio/platform-tools/state';
import { assertRepoName } from '../origin';
import { confirmed, IncompleteError, type Context, type Step } from '../step';
import { checkBeforeDeploy } from '../untested';

const WORKFLOW = 'deploy.yml';
/** The job of deploy.yml that deploys; its gate skips it when the production environment misses something. */
const DEPLOY_JOB = 'supabase';

const secretsCommand = () => portfolioCommand('secrets');

/** The hint belongs only to a smoke test that got a 503. The log is searched, never shown: it holds whatever the run printed. */
async function failureHint(ctx: Context, repo: string, id: number): Promise<string> {
  const means = `the chat function secrets are missing or invalid: run \`${secretsCommand()}\`, then deploy again. It can also be that content/assistant/model.yaml on GitHub's main names another provider than the one whose key you set, so the function asks for a key it does not have: make main's model.yaml the one you mean. ${originCheck(repo)} Then commit it and \`git push origin HEAD:main\`.`;
  try {
    // the response line only: the step's own script is in the log too, and names 503
    return /\bHTTP 503\b/.test(await ctx.github.failedLog(repo, id)) ? `\nThe smoke test got HTTP 503: ${means}` : '';
  } catch {
    return `\nIts log could not be read. If the smoke test got HTTP 503, ${means}`;
  }
}

/** Starts the workflow and waits. Resolves to the run's page, and only when the deploy job really ran and succeeded. */
export async function runDeploy(ctx: Context, repo: string): Promise<string> {
  const id = await ctx.task('Starting the Deploy workflow', () => ctx.github.runWorkflow(repo, WORKFLOW), { quiet: true });
  const url = runUrl(repo, id);
  ctx.log(`Deploy run: ${url}`);
  ctx.log('Watching it, which takes a few minutes. Ctrl+C stops the watching, not the run.');
  const unknown = (error: unknown) => {
    throw new IncompleteError(`${error instanceof Error ? error.message : String(error)}\nWhether it deployed is not known: look at ${url}`);
  };
  if (!(await ctx.task('Watching the Deploy run', () => ctx.github.watchRun(repo, id)).catch(unknown))) {
    throw new IncompleteError(`The Deploy run FAILED: ${url}${await failureHint(ctx, repo, id)}`);
  }
  const jobs = await ctx.github.runJobs(repo, id).catch(unknown);
  if (jobs.find((job) => job.name === DEPLOY_JOB)?.conclusion !== 'success') {
    throw new IncompleteError(
      `The run ended without an error, but nothing was deployed: it skipped the deploy because the production environment on GitHub misses something (the run's notice names it). Run \`${secretsCommand()}\`, then deploy again. ${url}`,
    );
  }
  return url;
}

/** A good run can still have built no site, so it is live only when a corpus is known to be. */
export async function assertSiteBuilt(ctx: Context, activeBefore: boolean | undefined, run: string): Promise<void> {
  if (activeBefore === true) return;
  let key = '';
  let live: string | null;
  try {
    const target = await resolveTarget('prod', { state: readState(ctx.root), supabase: ctx.supabase });
    key = target.serviceRoleKey;
    live = await ctx.corpusDb(target.url, key).activeVersionId();
  } catch (error) {
    const why = forForker(redact(error instanceof Error ? error.message : String(error), [key]));
    throw new IncompleteError(`The run succeeded, but whether the site was built is not known: the live corpus could not be read (${why}). Deploy skips the site build when there is no active corpus, and the run says which it did: ${run}`);
  }
  if (live === null) {
    throw new IncompleteError(`The database and the chat function are deployed, but the site was not built: there is no active corpus. Publish one (\`${portfolioCommand('release')}\`), then deploy again. ${run}`);
  }
}

/** How the production secrets differ from what this clone uses now; null when they name the same projects and address. */
export function secretsMismatch({ github, supabase, vercel, siteUrl, secrets }: State, setFor: SetFor | undefined = secrets?.setFor): string | null {
  if (!setFor) {
    return secrets?.switching
      ? `an address switch did not finish, so the production settings may name two addresses: run \`${portfolioCommand()}\`, then Settings, Domain, again, or the secrets step`
      : "no finished run of the secrets step is on record, so which projects GitHub's production secrets name is not known";
  }
  const differs = [
    // GitHub does not mind capitals
    ...(setFor.repo.toLowerCase() === github?.repo.toLowerCase() ? [] : ['GitHub repo']),
    ...(setFor.ref === supabase?.ref ? [] : ['Supabase project']),
    ...(setFor.projectId === vercel?.projectId ? [] : ['Vercel project']),
    ...(setFor.siteUrl === siteUrl ? [] : ['site address']),
  ];
  return differs.length === 0 ? null : `the production secrets were set for another ${differs.join(' and another ')} than this clone uses now`;
}

/** The earlier steps' repo and site, only if GitHub's secrets (what the workflow writes to) name them; the repo is checked. */
export async function deployTargets(ctx: Context, { finishingSwitch = false } = {}): Promise<{ repo: string; siteUrl: string }> {
  const state = readState(ctx.root);
  const { github, supabase, vercel, siteUrl, secrets } = state;
  const first = (step: string) => new IncompleteError(`A deploy goes to your own projects: run \`${portfolioCommand(step)}\` first. Nothing was deployed.`);
  if (!github) throw first('github');
  if (!siteUrl || !vercel) throw first('vercel');
  if (!supabase) throw first('supabase');
  const mismatch = secretsMismatch(state, secrets?.setFor ?? (finishingSwitch ? secrets?.switching : undefined));
  if (mismatch) {
    throw new IncompleteError(`The Deploy workflow writes to the projects named in GitHub's secrets, and ${mismatch}. Run \`${secretsCommand()}\` first. Nothing was deployed.`);
  }
  const found = await ctx.github.findRepo(github.repo);
  if (!found) throw new IncompleteError(`This GitHub login cannot see ${github.repo}. Nothing was deployed.`);
  assertRepoName(found, github.repo);
  return { repo: github.repo, siteUrl };
}

export const deployStep: Step = {
  id: 'deploy',
  title: 'Deploy',
  // a run on GitHub can end green without deploying, so only our own watched success counts
  detect: async (ctx) => (readState(ctx.root).steps.deploy === 'done' ? 'done' : 'todo'),
  async run(ctx, flags) {
    const { repo, siteUrl } = await deployTargets(ctx);
    ctx.log(`Deploy runs on ${repo} and puts main, as GitHub has it, into production: the database migrations, the chat function and the site. Changes you have not pushed are not deployed. A run started by hand does not wait for CI.`);
    const { active } = await checkBeforeDeploy(ctx, 'Nothing was deployed.');
    if (!(await confirmed(ctx, flags, 'Start the Deploy workflow now? It changes your production site.', false))) throw new IncompleteError('Nothing was deployed.');
    const run = await runDeploy(ctx, repo);
    await assertSiteBuilt(ctx, active, run);
    ctx.log(`Live: ${siteUrl}`, 'success');
  },
};
