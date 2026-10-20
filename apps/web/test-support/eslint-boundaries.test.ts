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
    ['@anthropic-ai/sdk'],
    ['@anthropic-ai/sdk/resources'],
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
