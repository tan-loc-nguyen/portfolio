// What needs content:build's generated modules is loaded on demand, after a build, and refused once its sources change.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { portfolioCommand } from '@portfolio/platform-tools/commands';
import { IncompleteError, type Context } from './step';

const BUILT_FROM = ['model.yaml', 'system-prompt.md', 'citation-markers.md'];
const loaded = new WeakMap<Context, string>();

const stampOf = (root: string) =>
  JSON.stringify(BUILT_FROM.map((name) => join(root, 'content', 'assistant', name)).map((file) => (existsSync(file) ? readFileSync(file, 'utf8') : '')));

/** `content:build` with this Node: pnpm is not on a forker's PATH, and nothing else runs the pre-script for us. */
export async function buildContent(ctx: Context): Promise<void> {
  const built = await ctx.node(['--import', 'tsx', join(ctx.root, 'tools', 'content', 'src', 'cli.ts'), 'build']);
  if (built.code !== 0) throw new IncompleteError(`content:build failed:\n${(built.stderr || built.stdout).trim()}`);
}

export async function corpusTools(ctx: Context) {
  const stamp = stampOf(ctx.root);
  const before = loaded.get(ctx);
  if (before !== undefined && before !== stamp) {
    throw new IncompleteError(`content/assistant changed after this program loaded it (for example a new model), so what it would check or release is out of date. Exit and run \`${portfolioCommand()}\` again.`);
  }
  if (before === undefined) await buildContent(ctx);
  const [corpus, warnings, chat] = await Promise.all([import('@portfolio/corpus-tools/cli'), import('@portfolio/corpus-tools/warnings'), import('@portfolio/shared/chat')]);
  loaded.set(ctx, stamp);
  return {
    parseArgs: corpus.parseArgs,
    runCorpus: corpus.runCorpus,
    assertReleaseReady: corpus.assertReleaseReady,
    evalKeyEnv: corpus.evalKeyEnv,
    untestedReasons: warnings.untestedReasons,
    evalFingerprint: chat.evalFingerprint,
    models: chat.MODEL_CONFIG,
  };
}
