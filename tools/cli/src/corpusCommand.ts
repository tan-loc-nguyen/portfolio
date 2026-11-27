// A `corpus` command run in this process (no pnpm on PATH): what it prints is made typeable, and eval keys are hidden.
import { corpusDir, layout } from '@portfolio/content-tools/layout';
import { PROVIDER_KEY_NAMES } from '@portfolio/corpus-tools/eval-keys';
import { forForker } from '@portfolio/platform-tools/commands';
import { redact } from '@portfolio/platform-tools/run';
import { compareWithMain } from '@portfolio/platform-tools/shipped';
import { readState } from '@portfolio/platform-tools/state';
import type { corpusTools } from './runtime';
import { CancelledError, IncompleteError, UsageError, type Context } from './step';

type Tools = Awaited<ReturnType<typeof corpusTools>>;

/** Every eval and chat key `env` holds. */
export const keysIn = (env: NodeJS.ProcessEnv): string[] =>
  Object.values(PROVIDER_KEY_NAMES).flatMap((names) => [env[names.eval] ?? '', env[names.chat] ?? '']).filter((key) => key.trim() !== '');

/** `env` is what the evals get; gh, supabase and vercel never see it. Resolves to the command's exit code. */
export async function runCorpusCommand(ctx: Context, tools: Tools, argv: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const secrets = keysIn(env);
  const shown = (text: string) => forForker(redact(text, secrets));
  try {
    return await tools.runCorpus(tools.parseArgs(argv), {
      env,
      log: (line) => ctx.log(shown(line)),
      interactive: ctx.interactive,
      // its questions are yes or no, and No is the default here too
      ask: async (question) => ((await ctx.ui.confirm(shown(question.replace(/\s*\[y\/N\]\s*$/i, '')), false)) ? 'y' : 'n'),
      state: () => readState(ctx.root),
      supabase: ctx.supabase,
      vercel: ctx.vercel,
      github: ctx.github,
      mainWarnings: async () => (await compareWithMain(ctx.git, readState(ctx.root).github?.repo)).warnings,
      makeDb: ctx.corpusDb,
      triggerHook: ctx.triggerHook,
      loadEvals: ctx.loadEvals,
      checkContent: (evals) => tools.assertReleaseReady(layout(ctx.root), evals),
      importDir: () => corpusDir(layout(ctx.root).personal),
    });
  } catch (error) {
    if (error instanceof CancelledError || error instanceof UsageError) throw error;
    throw new IncompleteError(shown(error instanceof Error ? error.message : String(error)));
  }
}
