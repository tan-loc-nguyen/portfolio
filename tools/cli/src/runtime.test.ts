import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { corpusTools } from './runtime';
import { IncompleteError } from './step';
import { failed, fakeContext, ok, removeTempRoots } from './testkit';

afterEach(removeTempRoots);

function context() {
  const ran: string[][] = [];
  const result = fakeContext({ node: async (args) => (ran.push(args), ok) });
  mkdirSync(join(result.ctx.root, 'content/assistant'), { recursive: true });
  const model = (text: string) => writeFileSync(join(result.ctx.root, 'content/assistant/model.yaml'), text);
  model('chat: one');
  return { ...result, ran, model };
}

describe('corpusTools: what needs the generated modules', () => {
  // `npm run portfolio` has no pre-script, and pnpm is not on a forker's PATH
  it('builds the content with this Node before loading them, once', async () => {
    const { ctx, ran } = context();
    await corpusTools(ctx);
    await corpusTools(ctx);
    expect(ran).toEqual([['--import', 'tsx', join(ctx.root, 'tools', 'content', 'src', 'cli.ts'), 'build']]);
  });

  it('a build that fails stops there, with what it said', async () => {
    const { ctx } = context();
    ctx.node = async () => failed('content/assistant/model.yaml: chat.provider is wrong');
    await expect(corpusTools(ctx)).rejects.toThrow(/content:build failed.*chat\.provider is wrong/s);
  });

  // a loaded module is never loaded again, so a model picked afterwards would be released against the old one
  it('refuses once the model or prompt changed after it was loaded', async () => {
    const { ctx, model } = context();
    await corpusTools(ctx);
    model('chat: two');
    const error = await corpusTools(ctx).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(IncompleteError);
    expect((error as Error).message).toMatch(/changed.*npm run portfolio/s);
  });
});
