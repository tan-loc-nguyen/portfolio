// What is untested right now: shown before every start of the Deploy workflow (Deploy, the domain switch, a release without tables) and by "Check before push".
import { resolveTarget } from '@portfolio/corpus-tools/target';
import { forForker, portfolioCommand } from '@portfolio/platform-tools/commands';
import type { CiState } from '@portfolio/platform-tools/github';
import { redact } from '@portfolio/platform-tools/run';
import { compareWithMain } from '@portfolio/platform-tools/shipped';
import { readState } from '@portfolio/platform-tools/state';
import { corpusTools } from './runtime';
import { IncompleteError, type Context } from './step';

export const PUSH_REMINDER = `A plain git push shows no warning, and no git hook is installed. A push to main that passes CI deploys by itself, so run \`${portfolioCommand('check')}\` before you push.`;

/** `active` is whether the hosted project has a live corpus; undefined when that could not be read. `stop`: see MainCheck. */
export type Untested = { reasons: string[]; active: boolean | undefined; stop: string | null };

export async function untested(ctx: Context): Promise<Untested> {
  const tools = await corpusTools(ctx);
  const state = readState(ctx.root);
  // Deploy and the site rebuild take GitHub's main, whatever this clone holds: how it differs, or that this is not known
  const main = await compareWithMain(ctx.git, state.github?.repo, { root: ctx.root, github: ctx.github });
  const { stop } = main;
  const unknown: string[] = [...main.warnings];

  let ci: CiState | undefined;
  try {
    if (state.github) ci = await ctx.github.mainTipCi(state.github.repo);
    // no repo is no result, and no result must never read as passed
    else unknown.push(`CI on main could not be checked: no GitHub repo is on record (${portfolioCommand('github')})`);
  } catch {
    unknown.push('CI on main could not be checked');
  }
  const nothingKnown = { active: null, currentFingerprint: '', mode: null, ...(ci !== undefined && { ci }) };

  let key = '';
  try {
    const target = await resolveTarget('prod', { state, supabase: ctx.supabase });
    key = target.serviceRoleKey;
    const live = await ctx.corpusDb(target.url, key).getActive();
    if (live === null) {
      const none = `there is no active corpus version, so Deploy skips the site build: publish one first (${portfolioCommand('release')})`;
      return { reasons: [none, ...tools.untestedReasons(nothingKnown), ...unknown], active: false, stop };
    }
    const currentFingerprint = live.content_hash ? await tools.evalFingerprint(live.content_hash) : '';
    // with the cases unknown the warning still says that not all ran
    const allCases = live.eval_mode === 'partial' ? await ctx.loadEvals().then((evals) => evals.listCases()).catch(() => undefined) : undefined;
    const reasons = tools.untestedReasons({ active: live, currentFingerprint, mode: live.eval_mode, ...(ci !== undefined && { ci }), ...(allCases && { allCases }) });
    return { reasons: [...reasons, ...unknown], active: true, stop };
  } catch (error) {
    const why = forForker(redact(error instanceof Error ? error.message : String(error), [key]));
    return { reasons: [`the live corpus could not be checked (${why}), so what was evaluated is not known`, ...tools.untestedReasons(nothingKnown), ...unknown], active: undefined, stop };
  }
}

export function printWarnings(ctx: Context, reasons: string[]): void {
  for (const reason of reasons) ctx.log(`warning: ${reason}`);
  if (reasons.length === 0) ctx.log("Nothing untested found in GitHub's main and this clone: the live corpus has a full eval for this clone's prompt, config and model, GitHub's main matches this clone in what shapes the chat, and CI on main passed. That is what the next deploy would ship, not what is live now: the site and chat stay as the last deploy left them.");
}

/** `look` again for as long as main has another model.yaml and a person at the terminal says they have dealt with it. */
export async function waitForPush<T extends { stop: string | null }>(ctx: Context, look: () => Promise<T>): Promise<T> {
  let found = await look();
  while (found.stop !== null && ctx.interactive) {
    ctx.log(found.stop);
    if (!(await ctx.ui.confirm('Have you run that in another terminal? Yes checks again; No leaves it for later.', false))) break;
    found = await look();
  }
  return found;
}

/** For every path that starts the Deploy workflow: nothing goes on while main has another model.yaml than this clone. */
export async function requireModelOnMain<T extends { stop: string | null }>(ctx: Context, look: () => Promise<T>, nothing: string): Promise<T> {
  const found = await waitForPush(ctx, look);
  // at a terminal it has just been shown
  if (found.stop !== null) throw new IncompleteError(`${ctx.interactive ? "GitHub's main still has another model.yaml (see above)." : found.stop}\n${nothing}`);
  return found;
}

/** That, then what is untested. */
export async function checkBeforeDeploy(ctx: Context, nothing: string): Promise<Untested> {
  const found = await requireModelOnMain(ctx, () => ctx.task('Checking what is untested', () => untested(ctx), { quiet: true }), nothing);
  printWarnings(ctx, found.reasons);
  return found;
}
