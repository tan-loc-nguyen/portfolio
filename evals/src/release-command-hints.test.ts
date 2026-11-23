// What is printed after a run that did not pass: retry commands that run as written, and nothing untrue. No model call: the run itself is mocked.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CorpusDb } from '@portfolio/corpus-tools/db';
import { CHAT_CONFIG } from '@portfolio/shared/chat';
import { recheckCommand, releaseCommand } from './release-command';

const aborted = vi.hoisted(() => async () => ({ pass: false, aborted: true, costUsd: 0 }));
vi.mock('@portfolio/corpus-tools/release', async (original) => ({ ...(await original<object>()), releaseDraft: aborted }));
vi.mock('@portfolio/corpus-tools/fingerprint', () => ({ recheckActive: aborted }));
vi.mock('./cases', () => ({ loadCases: () => [{ id: 'a', category: 'attack' }, { id: 'b', category: 'off_topic' }] }));
vi.mock('./sources', () => ({ caseDirsFor: () => [] }));
// no client is used, and these hints must not depend on the providers of model.yaml
vi.mock('./clients', () => ({ evalClients: () => ({}) }));

afterEach(() => vi.restoreAllMocks());

const env = { ANTHROPIC_EVAL_API_KEY: 'sk-eval-fake', OPENAI_EVAL_API_KEY: 'sk-eval-fake', OPENROUTER_EVAL_API_KEY: 'sk-eval-fake' };
const db = {} as CorpusDb;

describe.each(['local', 'prod'] as const)('cost-limit retry hints on the %s target', (target) => {
  const printed = async (run: () => Promise<unknown>) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await run();
    return log.mock.calls.flat().join('\n');
  };

  it('release', async () => {
    const args = { command: 'release', draftId: 'abc', model: CHAT_CONFIG.model, maxCostUsd: 1 } as const;
    expect(await printed(() => releaseCommand({ args, target, db, hook: async () => {}, env }))).toContain(`\`pnpm corpus release abc --target ${target} --max-cost 2\``);
  });

  it('a pick release retries the same pick: without it the copied command would run every eval', async () => {
    const args = { command: 'release', draftId: 'abc', model: CHAT_CONFIG.model, maxCostUsd: 1, evals: { mode: 'pick', categories: ['attack', 'off_topic'] } } as const;
    expect(await printed(() => releaseCommand({ args, target, db, hook: async () => {}, env }))).toContain(
      `\`pnpm corpus release abc --target ${target} --evals pick --categories attack,off_topic --max-cost 2\``,
    );
  });

  it('a recheck that did not pass claims no deploy block, since none exists', async () => {
    const out = await printed(() => recheckCommand({ maxCostUsd: 1, target, db, env }));
    expect(out).toContain('nothing was recorded: this run gave the active version no passing eval for this prompt, config and model. This does not block deploys.');
    expect(out).not.toMatch(/deploy check|keeps blocking/);
  });

  it('recheck', async () => {
    expect(await printed(() => recheckCommand({ maxCostUsd: 1, target, db, env }))).toContain(`\`pnpm corpus recheck --target ${target} --max-cost 2\``);
  });
});
