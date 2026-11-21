import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readState, writeState } from './state';

const root = () => mkdtempSync(join(tmpdir(), 'state-'));

describe('state', () => {
  it('readState on a missing file is empty', () => {
    expect(readState(root())).toEqual({ steps: {} });
  });

  it('writeState merges patches and steps, and leaves no temp file', () => {
    const dir = root();
    writeState(dir, { supabase: { ref: 'r', name: 'n', orgId: 'o' }, steps: { tools: 'done' } });
    const state = writeState(dir, { siteUrl: 'https://x.vercel.app', steps: { github: 'done' } });
    expect(state).toEqual({ supabase: { ref: 'r', name: 'n', orgId: 'o' }, siteUrl: 'https://x.vercel.app', steps: { tools: 'done', github: 'done' } });
    expect(readState(dir)).toEqual(state);
    expect(JSON.parse(readFileSync(join(dir, '.portfolio/state.json'), 'utf8'))).toEqual(state);
    expect(readdirSync(join(dir, '.portfolio'))).toEqual(['state.json']);
    expect(existsSync(join(dir, '.portfolio/state.json'))).toBe(true);
  });

  it.each(['{not json', '[1]', 'null', '{"steps": 3}'])('a corrupt state file (%s) names the file', (text) => {
    const dir = root();
    mkdirSync(join(dir, '.portfolio'));
    writeFileSync(join(dir, '.portfolio/state.json'), text);
    expect(() => readState(dir)).toThrow(/\.portfolio[/\\]state\.json is not valid/);
    expect(() => writeState(dir, { siteUrl: 'https://a' })).toThrow(/state\.json is not valid/);
  });
});
