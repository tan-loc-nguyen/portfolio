// What is untested right now (spec 7.8): shown by Deploy now, the domain switch, Status and "Check before push".
import { resolveTarget } from '@portfolio/corpus-tools/target';
import { forForker, portfolioCommand } from '@portfolio/platform-tools/commands';
import type { CiState } from '@portfolio/platform-tools/github';
import { redact } from '@portfolio/platform-tools/run';
import { readState } from '@portfolio/platform-tools/state';
import { corpusTools } from './runtime';
import type { Context } from './step';

export const PUSH_REMINDER = `A plain git push shows no warning, and no git hook is installed. A push to main that passes CI deploys by itself, so run \`${portfolioCommand('check')}\` before you push.`;

/** `active` is whether the hosted project has a live corpus; undefined when that could not be read. */
export type Untested = { reasons: string[]; active: boolean | undefined };

export async function untested(ctx: Context): Promise<Untested> {
  const tools = await corpusTools(ctx);
  const state = readState(ctx.root);
  const unknown: string[] = [];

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
      return { reasons: [none, ...tools.untestedReasons(nothingKnown), ...unknown], active: false };
    }
    const currentFingerprint = live.content_hash ? await tools.evalFingerprint(live.content_hash) : '';
    const reasons = tools.untestedReasons({ active: live, currentFingerprint, mode: live.eval_mode, ...(ci !== undefined && { ci }) });
    return { reasons: [...reasons, ...unknown], active: true };
  } catch (error) {
    const why = forForker(redact(error instanceof Error ? error.message : String(error), [key]));
    return { reasons: [`the live corpus could not be checked (${why}), so what was evaluated is not known`, ...tools.untestedReasons(nothingKnown), ...unknown], active: undefined };
  }
}

export function printWarnings(ctx: Context, reasons: string[]): void {
  for (const reason of reasons) ctx.log(`warning: ${reason}`);
  if (reasons.length === 0) ctx.log("Nothing untested found: the live corpus has a full eval for this clone's prompt, config and model, and CI on main passed.");
}
