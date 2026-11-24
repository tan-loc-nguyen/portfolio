import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// D28: what apps/web may import. `.server.ts` files (build-time loaders) get `postgres` and `@portfolio/shared/node`
// and nothing else that is forbidden; the override block must not drop the other bans (flat config replaces options).
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const eslint = new ESLint({ cwd: ROOT });

async function banned(filePath: string, source: string): Promise<boolean> {
  const [result] = await eslint.lintText(source, { filePath: `${ROOT}${filePath}` });
  return (result?.messages ?? []).some((m) => m.ruleId === 'no-restricted-imports');
}

const SERVER = 'apps/web/app/content/x.server.ts';
const CLIENT = 'apps/web/app/content/x.ts';

describe('apps/web import boundaries', () => {
  it.each([
    ['@ai-sdk/anthropic'],
    ['@ai-sdk/anthropic/internal'],
    ['@ai-sdk/openai'],
    ['@portfolio/shared/chat'],
    ['@portfolio/shared/chat/prompt'],
    ['@supabase/supabase-js'],
  ])('%s is banned in both client and .server.ts files', async (name) => {
    const code = `import x from '${name}'; export default x;\n`;
    expect(await banned(CLIENT, code), `client ${name}`).toBe(true);
    expect(await banned(SERVER, code), `server ${name}`).toBe(true);
  });

  it.each([['postgres'], ['@portfolio/shared/node']])('%s is banned in client files, allowed in .server.ts', async (name) => {
    const code = `import x from '${name}'; export default x;\n`;
    expect(await banned(CLIENT, code)).toBe(true);
    expect(await banned(SERVER, code)).toBe(false);
  });
});

describe('shared import boundaries: no provider SDK in the browser bundle', () => {
  const SHARED = 'packages/shared/src/chat/x.ts';
  const refused = async (source: string) => {
    const [result] = await eslint.lintText(source, { filePath: `${ROOT}${SHARED}` });
    return (result?.messages ?? []).some((m) => m.ruleId === '@typescript-eslint/no-restricted-imports');
  };

  it.each(['@ai-sdk/anthropic', '@ai-sdk/openai', '@ai-sdk/provider'])('%s may only be imported as a type', async (name) => {
    expect(await refused(`import x from '${name}'; export default x;\n`)).toBe(true);
    expect(await refused(`import type { X } from '${name}'; export type Y = X;\n`)).toBe(false);
  });
});
