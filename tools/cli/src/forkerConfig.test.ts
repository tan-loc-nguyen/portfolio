// CI's stand-in for a fork: another provider, other models, another local project. And the fixtures tests use instead.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseModelConfig } from '@portfolio/content-tools/model';
import { MODEL_CONFIG } from '@portfolio/shared/chat';
import { afterEach, describe, expect, it } from 'vitest';
import { MODEL_CONFIG as CLAUDE } from '../../../packages/shared/src/__fixtures__/claude-model';
import { applyForkerConfig, forkerModelYaml, forkerSupabaseConfig } from './forkerConfig';
import { MODEL_YAML, removeTempRoots, SUPABASE_TOML, tempRoot } from './testkit';

afterEach(removeTempRoots);

const portLines = (toml: string) => [...toml.matchAll(/^((?:\w+_)?port) *= *(\d+)/gm)].map((m) => ({ key: m[1] as string, port: Number(m[2]) }));
const projectId = (toml: string) => /^project_id *= *"([\w-]+)"/m.exec(toml)?.[1];

describe('the model config tests see', () => {
  it('is the Claude fixture, not whatever content/assistant/model.yaml says', () => {
    expect(MODEL_CONFIG).toBe(CLAUDE); // the same object: equal values would pass on the shipped config without the alias
  });

  it('is the same in the YAML fixture that temp clones get', () => {
    expect(parseModelConfig(MODEL_YAML)).toEqual({ ok: true, value: CLAUDE });
  });
});

describe('the config of the stand-in fork', () => {
  it('is a valid model.yaml that shares no provider, model or price with the Claude fixture', () => {
    const parsed = parseModelConfig(forkerModelYaml());
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const { chat, judge } = parsed.value;
    expect(chat.provider).not.toBe('anthropic');
    expect(judge.provider).not.toBe('anthropic');
    expect(judge.provider).not.toBe(chat.provider);
    for (const role of ['chat', 'judge'] as const) {
      expect(parsed.value[role].model).not.toBe(CLAUDE[role].model);
      for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) expect(parsed.value[role].prices[key]).not.toBe(CLAUDE[role].prices[key]);
    }
  });

  it.each([
    ['the shipped ports', SUPABASE_TOML],
    ['ports a fork already changed', SUPABASE_TOML.replace(/= 553/g, '= 617').replace('"portfolio"', '"mine"')],
  ])('renames the project and moves every port, from %s', (_name, toml) => {
    const out = forkerSupabaseConfig(toml);
    expect(projectId(out)).toBeDefined();
    expect(projectId(out)).not.toBe(projectId(toml));
    const [before, after] = [portLines(toml), portLines(out)];
    expect(after.map((p) => p.key)).toEqual(before.map((p) => p.key));
    after.forEach((entry, i) => expect(entry.port).not.toBe(before[i]!.port));
    expect(new Set(after.map((p) => p.port)).size).toBe(after.length);
    // the guard of repo.test.ts has to hold for it too
    expect(after.filter((p) => (p.port >= 54320 && p.port <= 54329) || p.port === 8083)).toEqual([]);
    // everything else, comments included, is untouched
    const rest = (text: string) => text.split('\n').filter((line) => !/^(project_id|(\w+_)?port) *=/.test(line));
    expect(rest(out)).toEqual(rest(toml));
  });

  const clone = () => {
    const root = tempRoot();
    for (const [path, text] of [['content/assistant/model.yaml', MODEL_YAML], ['supabase/config.toml', SUPABASE_TOML]] as const) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return { root, read: (path: string) => readFileSync(join(root, path), 'utf8') };
  };

  // it overwrites two committed files, so it must never run in someone's own clone
  it.each([{}, { CI: 'true' }, { CI: '1' }, { GITHUB_ACTIONS: '' }, { GITHUB_ACTIONS: 'false' }])('is refused outside GitHub Actions (%j), and nothing is written', (env) => {
    const { root, read } = clone();
    expect(() => applyForkerConfig(root, env)).toThrow(/only runs in GitHub Actions/);
    expect(read('content/assistant/model.yaml')).toBe(MODEL_YAML);
    expect(read('supabase/config.toml')).toBe(SUPABASE_TOML);
  });

  it('is written over both files in GitHub Actions', () => {
    const { root, read } = clone();
    applyForkerConfig(root, { GITHUB_ACTIONS: 'true' });
    expect(read('content/assistant/model.yaml')).toBe(forkerModelYaml());
    expect(read('supabase/config.toml')).toBe(forkerSupabaseConfig(SUPABASE_TOML));
  });
});
