// Settings, Eval key: saves only an eval key, under its eval name, to .env.local; never shown.
import { existsSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PROVIDER_KEY_NAMES } from '@portfolio/corpus-tools/eval-keys';
import { formatEnvLine } from '@portfolio/env-tools/sync';
import { PROVIDERS, type Provider } from '@portfolio/shared';
import { readModelFile } from '../prices';
import { confirmed, IncompleteError, MissingFlagError, UsageError, type Action, type Context, type Flags } from '../step';
import { explainKey } from '../keyHelp';

const FILE = '.env.local';
// what the providers' keys are made of: nothing that could end the line or the quotes
const KEY = /^[A-Za-z0-9._-]{8,512}$/;

async function assertSafeToWrite(ctx: Context): Promise<void> {
  if (lstatSync(join(ctx.root, FILE), { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new IncompleteError(`${FILE} is a symbolic link, so where a key written to it would end up is not known. Nothing was saved.`);
  }
  const ignored = await ctx.git(['check-ignore', '-q', FILE]);
  if (ignored.code === 1) throw new IncompleteError(`${FILE} is not ignored by git, so a key in it could be committed. Add \`.env*\` and \`!.env.example\` to .gitignore, then run this again. Nothing was saved.`);
  if (ignored.code !== 0) throw new IncompleteError(`git check-ignore failed (${ignored.stderr.trim()}), so nothing was saved.`);
}

/** Replaces every line that sets `name` and keeps all others; one rename, and a new file only you can read. */
function saveKey(root: string, name: string, value: string): void {
  const file = join(root, FILE);
  const own = new RegExp(`^\\s*(export\\s+)?${name}\\s*=`);
  const lines = (existsSync(file) ? readFileSync(file, 'utf8') : '').split('\n').filter((line) => !own.test(line));
  while (lines.length > 0 && lines.at(-1) === '') lines.pop();
  const temp = `${file}.tmp-${process.pid}`;
  try {
    writeFileSync(temp, [...lines, formatEnvLine(name, value), ''].join('\n'), { mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

async function chooseProvider(ctx: Context): Promise<Provider> {
  if (!ctx.interactive) throw new MissingFlagError('--provider', `one of ${PROVIDERS.join(', ')}`);
  const chat = readModelFile(ctx.root).config.chat.provider;
  const ordered = [chat, ...PROVIDERS.filter((provider) => provider !== chat)];
  return ctx.ui.select<Provider>('An eval key for which provider?', ordered.map((value) => ({ value, label: value })));
}

async function run(ctx: Context, flags: Flags): Promise<void> {
  const given = flags['provider'];
  // not repeated: it may be the key itself
  if (given !== undefined && !PROVIDERS.includes(given as Provider)) throw new UsageError(`--provider is one of ${PROVIDERS.join(', ')}. Nothing was done.`);
  await assertSafeToWrite(ctx);
  const provider = (given as Provider | undefined) ?? (await chooseProvider(ctx));
  const name = PROVIDER_KEY_NAMES[provider].eval;
  ctx.log(`This saves ${name} in ${FILE} on this machine, for evals only. Use a key made for evals, not the key your live chat uses: that is a production secret, and no production secret is written to disk.`);

  explainKey(ctx, name);
  const value = (ctx.interactive ? await ctx.ui.password(`${name}: paste the ${provider} eval key (hidden)`) : (ctx.env[name] ?? '')).trim();
  if (!ctx.interactive && value === '') throw new UsageError(`missing the environment variable ${name}: without a terminal the key is read from there, never from a flag. Nothing was saved.`);
  if (!KEY.test(value)) {
    const why = 'That cannot be an API key: it must be one line of letters, digits, dots, dashes and underscores. It is not shown, and nothing was saved.';
    throw ctx.interactive ? new IncompleteError(why) : new UsageError(why);
  }
  if (!(await confirmed(ctx, flags, `Save ${name} to ${FILE}? Only if it is a key for evals, not your live chat's.`, false))) throw new IncompleteError('Nothing was saved.');
  saveKey(ctx.root, name, value);
  ctx.log(`Saved ${name} to ${FILE}. Delete that line to stop using it.`);
}

export const evalKeyAction: Action = { id: 'eval-key', title: 'Eval key', options: { provider: { type: 'string' } }, run };
