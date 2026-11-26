// The eval key setting, on a throwaway clone: it writes only <PROVIDER>_EVAL_API_KEY into that clone's .env.local.
import { cpSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { workspaceRoot } from '@portfolio/platform-tools/run';
import { parseEnv } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { IncompleteError, MissingFlagError, UsageError } from '../step';
import { failed, fakeContext, fakeGit, removeTempRoots, tempRoot, type FakeOptions } from '../testkit';
import { evalKeyAction } from './evalKey';

afterEach(removeTempRoots);

const KEY = 'sk-ant-SENTINEL_eval-0123456789';
const OTHER = "ANTHROPIC_API_KEY=dev-key\n# a comment\nSUPABASE_URL='http://127.0.0.1:55321'\n";

function context(options: FakeOptions & { file?: string | null } = {}) {
  const { file = null, ...rest } = options;
  const root = tempRoot();
  mkdirSync(join(root, 'content/assistant'), { recursive: true });
  cpSync(join(workspaceRoot(), 'content/assistant/model.yaml'), join(root, 'content/assistant/model.yaml'));
  if (file !== null) writeFileSync(join(root, '.env.local'), file);
  return fakeContext({ root, ...rest });
}
const envFile = (root: string) => join(root, '.env.local');
const read = (root: string) => readFileSync(envFile(root), 'utf8');
const run = (result: ReturnType<typeof context>, flags: Record<string, string | boolean> = {}) => evalKeyAction.run(result.ctx, flags).then(() => undefined, (e: unknown) => e as Error);
const notShown = (result: ReturnType<typeof context>, error?: Error) => expect(`${result.output()}\n${error?.message ?? ''}\n${JSON.stringify(result.asked)}`).not.toContain('SENTINEL');

describe('eval key setting', () => {
  it('saves the pasted key as the eval key in .env.local, keeping every other line', async () => {
    const result = context({ file: OTHER, answers: ['anthropic', KEY, true] });
    expect(await run(result)).toBeUndefined();
    expect(read(result.ctx.root)).toBe(`${OTHER}ANTHROPIC_EVAL_API_KEY='${KEY}'\n`);
    expect(parseEnv(read(result.ctx.root))['ANTHROPIC_EVAL_API_KEY']).toBe(KEY);
    notShown(result);
  });

  it('warns that the live chat key must not go there, and asks with No as the default', async () => {
    const result = context({ answers: ['anthropic', KEY, false] });
    const error = await run(result);
    expect(result.output()).toMatch(/not the key your live chat uses.*production secret/is);
    expect(result.asked.map((a) => a.kind)).toEqual(['select', 'password', 'confirm']);
    expect(result.asked.at(-1)?.initial).toBe(false);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(() => read(result.ctx.root)).toThrow();
    notShown(result, error);
  });

  it('replaces an older line of that name, also an exported one', async () => {
    const result = context({ file: `export ANTHROPIC_EVAL_API_KEY=old1\n${OTHER}ANTHROPIC_EVAL_API_KEY = 'old2'\n# ANTHROPIC_EVAL_API_KEY=\n`, answers: ['anthropic', KEY, true] });
    await run(result);
    expect(read(result.ctx.root)).toBe(`${OTHER}# ANTHROPIC_EVAL_API_KEY=\nANTHROPIC_EVAL_API_KEY='${KEY}'\n`);
  });

  it.skipIf(process.platform === 'win32')('a new file is readable by you only', async () => {
    const result = context({ answers: ['openai', KEY, true] });
    await run(result);
    expect(read(result.ctx.root)).toBe(`OPENAI_EVAL_API_KEY='${KEY}'\n`);
    expect(statSync(envFile(result.ctx.root)).mode & 0o777).toBe(0o600);
  });

  it('writes nothing when git does not ignore .env.local', async () => {
    const git = fakeGit({}, { 'check-ignore -q .env.local': failed('', 1) });
    const result = context({ git: git.git, answers: [] });
    const error = await run(result);
    expect(error?.message).toMatch(/\.env\.local is not ignored by git/);
    expect(() => read(result.ctx.root)).toThrow();
  });

  it.skipIf(process.platform === 'win32')('writes nothing through a symbolic link', async () => {
    const result = context({ answers: [] });
    writeFileSync(join(result.ctx.root, 'target'), 'KEEP=1\n');
    symlinkSync(join(result.ctx.root, 'target'), envFile(result.ctx.root));
    expect((await run(result))?.message).toMatch(/symbolic link/);
    expect(readFileSync(join(result.ctx.root, 'target'), 'utf8')).toBe('KEEP=1\n');
  });

  it.each(["SENTINEL'quote-123456", 'SENTINEL two words 123', 'SENTINEL\nANTHROPIC_API_KEY=x', 'short'])('refuses a value that is not a key (%j), without repeating it', async (bad) => {
    const result = context({ interactive: false, env: { ANTHROPIC_EVAL_API_KEY: bad } });
    const error = await run(result, { provider: 'anthropic', yes: true });
    expect(error).toBeInstanceOf(UsageError);
    notShown(result, error);
    expect(() => read(result.ctx.root)).toThrow();
  });

  it('without a terminal reads the variable of that name, never a flag, and needs --provider and --yes', async () => {
    const result = context({ interactive: false, env: { ANTHROPIC_EVAL_API_KEY: KEY } });
    expect((await run(result, { yes: true }))?.message).toContain('--provider');
    expect(await run(result, { provider: 'anthropic' })).toBeInstanceOf(MissingFlagError);
    expect((await run(result, { provider: 'openai', yes: true }))?.message).toContain('OPENAI_EVAL_API_KEY');
    expect((await run(result, { provider: 'SENTINEL', yes: true }))?.message).not.toContain('SENTINEL');
    expect(await run(result, { provider: 'anthropic', yes: true })).toBeUndefined();
    expect(parseEnv(read(result.ctx.root))['ANTHROPIC_EVAL_API_KEY']).toBe(KEY);
    notShown(result);
  });

  it('offers the chat provider first, and every provider', async () => {
    const result = context({ answers: ['anthropic', KEY, true] });
    await run(result);
    expect(result.asked[0]?.values).toEqual(['anthropic', 'openai', 'openrouter']);
  });
});
