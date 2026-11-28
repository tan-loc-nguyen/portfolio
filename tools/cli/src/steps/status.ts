// Status and "Check before push": both only read, platforms are asked for names alone, and errors are redacted.
import { PROVIDER_KEY_NAMES } from '@portfolio/corpus-tools/eval-keys';
import { resolveTarget } from '@portfolio/corpus-tools/target';
import { providerKeyName } from '@portfolio/env-tools/sync';
import { forForker, portfolioCommand } from '@portfolio/platform-tools/commands';
import { redact } from '@portfolio/platform-tools/run';
import { readState, type State } from '@portfolio/platform-tools/state';
import { keysIn } from '../corpusCommand';
import { corpusTools } from '../runtime';
import type { Action, Context } from '../step';
import { printWarnings, PUSH_REMINDER, untested } from '../untested';
import { functionSecrets, GITHUB_SECRETS, GITHUB_VARIABLES, replaceable, report, VERCEL_VARIABLES } from './secrets';

const ENVIRONMENT = 'production';

/** Runs one part; a part that cannot be read says so and the rest still show. */
async function part(ctx: Context, title: string, known: string[], read: () => Promise<void>): Promise<void> {
  try {
    await ctx.task(`Reading: ${title.replace(/:$/, '')}`, read, { quiet: true });
  } catch (error) {
    ctx.log(`${title}\n  could not be read: ${forForker(redact(error instanceof Error ? error.message : String(error), known))}`);
  }
}

function showClone(ctx: Context, state: State): void {
  const unset = (step: string) => `not set (${portfolioCommand(step)})`;
  ctx.log('This clone:');
  ctx.log(`  GitHub repo: ${state.github?.repo ?? unset('github')}`);
  ctx.log(`  Supabase project: ${state.supabase ? `${state.supabase.name} (${state.supabase.ref})` : unset('supabase')}`);
  ctx.log(`  Vercel project: ${state.vercel?.name ?? unset('vercel')}`);
  ctx.log(`  Site: ${state.siteUrl ?? unset('vercel')}`);
}

async function showPlatforms(ctx: Context, state: State, known: string[]): Promise<void> {
  const { github, vercel, supabase } = state;
  const named = (title: string, expected: string[], list: () => Promise<string[]>) => part(ctx, title, known, async () => report(ctx, title, expected, await list()));
  if (github) {
    await named(`GitHub secrets (${github.repo}, environment ${ENVIRONMENT}):`, GITHUB_SECRETS, () => ctx.github.listSecretNames(github.repo, ENVIRONMENT));
    await named(`GitHub variables (${github.repo}, environment ${ENVIRONMENT}):`, GITHUB_VARIABLES, () => ctx.github.listVariableNames(github.repo, ENVIRONMENT));
  }
  if (vercel) await named(`Vercel variables (${vercel.name}, production):`, VERCEL_VARIABLES, () => ctx.vercel.envNames(vercel));
  if (supabase) {
    await part(ctx, 'Chat function secrets:', known, async () => {
      report(ctx, `Chat function secrets (${supabase.name}, ${supabase.ref}):`, functionSecrets(providerKeyName(ctx.root)), await ctx.supabase.listFunctionSecretNames(supabase.ref));
    });
  }
}

async function showLive(ctx: Context, state: State, known: string[]): Promise<void> {
  if (!state.supabase) return;
  await part(ctx, 'Live corpus:', known, async () => {
    const tools = await corpusTools(ctx);
    const target = await resolveTarget('prod', { state, supabase: ctx.supabase });
    known.push(target.serviceRoleKey);
    const db = ctx.corpusDb(target.url, target.serviceRoleKey);
    const active = await db.getActive();
    if (!active) return ctx.log(`Live corpus:\n  no active version (publish one: ${portfolioCommand('release')})`);
    const { eval_passed_at: passed } = await db.getVersion(active.id);
    const full = active.eval_full_fingerprint;
    const covers = full === null ? 'none on record for this version' : full === (await tools.evalFingerprint(active.content_hash ?? '')) ? "covers this clone's prompt, config and model" : "older than this clone's prompt, config or model";
    ctx.log(
      `Live corpus:\n  Active version ${active.id}: eval mode ${active.eval_mode ?? 'unknown'}, ${active.eval_cases?.length ?? 0} case(s) in the last recorded run; last passing eval: ${passed?.slice(0, 10) ?? 'never'}\n  Last full eval: ${covers}`,
    );
  });
}

async function showEvalKeys(ctx: Context, known: string[]): Promise<void> {
  await part(ctx, 'Eval keys on this machine:', known, async () => {
    const tools = await corpusTools(ctx);
    // names only: which of them your shell or .env.local holds
    const env = tools.evalKeyEnv(ctx.root, ctx.env as NodeJS.ProcessEnv);
    known.push(...keysIn(env));
    const providers = new Set([tools.models.chat.provider, tools.models.judge.provider]);
    const names = [...providers].flatMap((provider) => [PROVIDER_KEY_NAMES[provider].eval, PROVIDER_KEY_NAMES[provider].chat]);
    report(ctx, 'Eval keys on this machine (.env.local or your shell; either name of a provider does):', names, names.filter((name) => (env[name] ?? '').trim() !== ''));
  });
}

async function status(ctx: Context): Promise<void> {
  const state = readState(ctx.root);
  // a CLI started here inherits the shell's values, and could quote one in an error
  const known = [...replaceable(providerKeyName(ctx.root)).map((name) => ctx.env[name] ?? ''), ...keysIn(ctx.env as NodeJS.ProcessEnv)].filter((value) => value.trim() !== '');
  showClone(ctx, state);
  // these two first: they learn .env.local's keys and the service key, which everything after them then hides
  await showEvalKeys(ctx, known);
  await showLive(ctx, state, known);
  await showPlatforms(ctx, state, known);
  const repo = state.github?.repo;
  if (repo) await part(ctx, 'CI on main:', known, async () => ctx.log(`CI on main: ${await ctx.github.mainTipCi(repo)}`));
}

export const statusAction: Action = { id: 'status', title: 'Status', run: status };

export const checkAction: Action = {
  id: 'check',
  title: 'Check before push',
  async run(ctx) {
    ctx.log("What is untested: this clone's prompt, config and model are compared with your live corpus, its files with GitHub's main, and CI is that of main as it is on GitHub now, not of what you have yet to push.");
    printWarnings(ctx, (await untested(ctx)).reasons);
    ctx.log(PUSH_REMINDER);
  },
};
