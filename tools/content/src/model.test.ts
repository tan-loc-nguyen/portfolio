import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkContent } from './check.ts';
import { LAYOUT } from './layout.ts';
import { parseModelConfig } from './model.ts';
import { tempRoot } from './testkit.ts';

type Entry = Record<string, unknown>;
const prices = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };
// JSON is valid YAML, so each case is one object with one thing changed
const yaml = (chat: Entry = {}, judge: Entry = {}) =>
  JSON.stringify({
    chat: { provider: 'anthropic', model: 'some-model', effort: 'low', prices, ...chat },
    judge: { provider: 'anthropic', model: 'judge-model', prices, ...judge },
  });
const problems = (text: string): string => {
  const result = parseModelConfig(text);
  return result.ok ? '' : result.problems.join('\n');
};

describe('parseModelConfig', () => {
  it('accepts a full config', () => {
    expect(parseModelConfig(yaml())).toEqual({ ok: true, value: JSON.parse(yaml()) });
  });

  it('accepts every provider, any model id, and a chat without effort', () => {
    expect(problems(yaml({ provider: 'openai', model: 'gpt-x', effort: undefined }))).toBe('');
    expect(problems(yaml({ provider: 'openrouter', model: 'vendor/model-1.5:free', effort: undefined }, { provider: 'openrouter' }))).toBe('');
    expect(problems(yaml({ effort: undefined }))).toBe('');
  });

  it('rejects an unknown provider', () => {
    expect(problems(yaml({ provider: 'acme', effort: undefined }))).toMatch(/chat\.provider/);
    expect(problems(yaml({}, { provider: 'acme' }))).toMatch(/judge\.provider/);
  });

  it('rejects effort on openai', () => {
    expect(problems(yaml({ provider: 'openai' }))).toMatch(/chat\.effort: .*anthropic/);
    expect(problems(yaml({ provider: 'openrouter' }))).toMatch(/chat\.effort: .*anthropic/);
  });

  it('rejects an unknown effort, an effort on the judge and an unknown key', () => {
    expect(problems(yaml({ effort: 'max' }))).toMatch(/chat\.effort/);
    expect(problems(yaml({}, { effort: 'low' }))).toMatch(/judge: .*effort/);
    expect(problems(yaml({ prices: { ...prices, cachRead: 1 } }))).toMatch(/cachRead/);
  });

  it('rejects negative prices', () => {
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
      expect(problems(yaml({ prices: { ...prices, [key]: -0.01 } }))).toMatch(new RegExp(`chat\\.prices\\.${key}`));
      expect(problems(yaml({}, { prices: { ...prices, [key]: -1 } }))).toMatch(new RegExp(`judge\\.prices\\.${key}`));
    }
  });

  it('rejects prices that are not finite numbers, and a missing input or output price', () => {
    expect(problems(yaml().replace('"input":2', '"input":.inf'))).toMatch(/chat\.prices\.input/);
    expect(problems(yaml().replace('"input":2', '"input":.nan'))).toMatch(/chat\.prices\.input/);
    expect(problems(yaml({ prices: { ...prices, output: '10' } }))).toMatch(/chat\.prices\.output/);
    expect(problems(yaml({ prices: { input: 2 } }))).toMatch(/chat\.prices\.output/);
  });

  it('accepts a price of 0 (a free model)', () => {
    expect(problems(yaml({ provider: 'openrouter', effort: undefined, prices: { input: 0, output: 0, cacheWrite: 0 } }))).toBe('');
  });

  // was 'cache prices default to input': since cacheWrite is required, only cacheRead has a default
  it('cacheRead defaults to input, on every provider: that can only count too much', () => {
    const result = parseModelConfig(
      yaml({ provider: 'openai', effort: undefined, prices: { input: 3, output: 15, cacheWrite: 3 } }, { provider: 'openrouter', prices: { input: 4, output: 20, cacheWrite: 5 } }),
    );
    expect(result.ok && result.value.chat.prices).toEqual({ input: 3, output: 15, cacheRead: 3, cacheWrite: 3 });
    expect(result.ok && result.value.judge.prices).toEqual({ input: 4, output: 20, cacheRead: 4, cacheWrite: 5 });
    const claude = parseModelConfig(yaml({ prices: { input: 2, output: 10, cacheWrite: 2.5 } }));
    expect(claude.ok && claude.value.chat.prices).toEqual({ input: 2, output: 10, cacheRead: 2, cacheWrite: 2.5 });
  });

  it.each([
    ['anthropic', 'claude-sonnet-5-5'],
    ['openai', 'gpt-5.6'],
    ['openrouter', 'anthropic/claude-sonnet-5.5'],
    ['openrouter', 'vendor/free-model:free'],
  ])('%s (%s) must give cacheWrite, for the chat and the judge, and the message says why and what to enter', (provider, model) => {
    const entry = { provider, model, effort: undefined, prices: { input: 2, output: 10, cacheRead: 0.1 } };
    const why =
      'prices\\.cacheWrite: required: a cache write can cost more than input, so defaulting to input would make the spend cap stop late; use the input price if your provider does not charge extra for cache writes';
    expect(problems(yaml(entry))).toMatch(new RegExp(`chat\\.${why}`));
    expect(problems(yaml({}, entry))).toMatch(new RegExp(`judge\\.${why}`));
  });

  it('rejects a blank model id or one with spaces, a missing judge, and invalid YAML', () => {
    expect(problems(yaml({ model: '' }))).toMatch(/chat\.model/);
    expect(problems(yaml({ model: 'two words' }))).toMatch(/chat\.model/);
    expect(problems(JSON.stringify({ chat: JSON.parse(yaml()).chat }))).toMatch(/judge/);
    expect(problems('chat: [')).toMatch(/invalid YAML/);
    expect(problems('')).not.toBe('');
  });
});

describe('content/assistant/model.yaml', () => {
  it('the committed file is valid', () => {
    expect(problems(readFileSync(LAYOUT.modelConfig, 'utf8'))).toBe('');
  });

  it('content:check names the file when it is invalid', () => {
    const t = tempRoot();
    writeFileSync(t.l.modelConfig, yaml({ provider: 'acme' }));
    expect(checkContent(t.l, { data: 'example' }).errors.join('\n')).toMatch(/content\/assistant\/model\.yaml: chat\.provider/);
    t.cleanup();
  });
});
