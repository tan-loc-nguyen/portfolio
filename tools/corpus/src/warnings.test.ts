// Spec 7.8: before any deployment the user sees what is untested.
import { describe, expect, it } from 'vitest';
import type { ActiveVersion } from './db';
import { untestedReasons } from './warnings';

const active = (over: Partial<ActiveVersion> = {}): ActiveVersion => ({ id: 'v', content_hash: 'h', eval_fingerprint: 'f', eval_mode: 'full', eval_cases: ['a'], eval_full_fingerprint: 'f', ...over });

describe('untestedReasons', () => {
  it('nothing to say after a full eval on the current prompt with green CI', () => {
    expect(untestedReasons({ active: active(), currentFingerprint: 'f', mode: 'full', ci: 'success' })).toEqual([]);
  });

  it('the prompt, config or model changed since the last full eval', () => {
    expect(untestedReasons({ active: active(), currentFingerprint: 'g', mode: 'full' })).toEqual(['the prompt, config or model changed since the last full eval']);
  });

  it('says nothing about a change when there never was a full eval to compare with, or no active version', () => {
    expect(untestedReasons({ active: active({ eval_full_fingerprint: null }), currentFingerprint: 'g', mode: 'full' })).toEqual([]);
    expect(untestedReasons({ active: null, currentFingerprint: 'g', mode: 'full' })).toEqual([]);
  });

  it('evals were skipped for this corpus', () => {
    expect(untestedReasons({ active: null, currentFingerprint: '', mode: 'skipped' })).toEqual(['evals were skipped for this corpus']);
  });

  it('only <categories> were checked', () => {
    expect(untestedReasons({ active: null, currentFingerprint: '', mode: 'partial', categories: ['fact', 'trap'] })).toEqual(['only fact, trap were checked']);
    expect(untestedReasons({ active: active({ eval_mode: 'partial', eval_cases: ['x', 'y'] }), currentFingerprint: 'f', mode: 'partial' })).toEqual(['only x, y were checked']);
  });

  it.each(['failure', 'running', 'none'] as const)('CI on main is %s', (ci) => {
    expect(untestedReasons({ active: null, currentFingerprint: '', mode: 'full', ci })).toEqual([`CI on main is ${ci}`]);
  });
});
