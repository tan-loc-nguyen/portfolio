// The served function's model config in the integration suite (plain files in a temp root, no Supabase needed).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { MODEL_CONFIG as CLAUDE } from '../../../../packages/shared/src/__fixtures__/claude-model.ts';
import { buildContent } from '../../../../tools/content/src/build.ts';
import { layout } from '../../../../tools/content/src/layout.ts';
import { useClaudeModel } from './fixtureModel.ts';

const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const FORK = JSON.stringify({
  chat: { provider: 'openrouter', model: 'a-vendor/a-model', prices: { input: 1, output: 2, cacheRead: 1, cacheWrite: 1 } },
  judge: { provider: 'openai', model: 'a-judge', prices: { input: 3, output: 4, cacheRead: 3, cacheWrite: 3 } },
});
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

/** A fork's clone on another provider, with its content built. */
function fork() {
  const root = mkdtempSync(join(tmpdir(), 'chat-it-model-'));
  roots.push(root);
  for (const dir of ['content', 'data/example']) cpSync(join(REPO, dir), join(root, dir), { recursive: true });
  writeFileSync(join(root, 'content/assistant/model.yaml'), FORK);
  buildContent(layout(root));
  const generated = () => readFileSync(layout(root).generated.model, 'utf8');
  return { root, generated };
}
const configIn = (module: string): unknown => JSON.parse(module.slice(module.indexOf('= {') + 2, module.lastIndexOf('}') + 1));

describe('useClaudeModel (the suite fakes Anthropic only)', () => {
  it("builds the function with exactly the Claude test config, whatever the fork's model.yaml says", () => {
    const { root, generated } = fork();
    expect(configIn(generated())).toMatchObject({ chat: { provider: 'openrouter' } });
    useClaudeModel(root);
    expect(configIn(generated())).toEqual(CLAUDE);
    // the fork's own file is never written
    expect(readFileSync(join(root, 'content/assistant/model.yaml'), 'utf8')).toBe(FORK);
  });

  it("puts the fork's generated config back, byte for byte", () => {
    const { root, generated } = fork();
    const before = generated();
    useClaudeModel(root)();
    expect(generated()).toBe(before);
  });
});
