import { describe, expect, it } from 'vitest';
import { LIMITS } from '../limits';
import { CHAT_CONFIG } from './config';
import type { ChatConfig } from './config';
import { evalFingerprint, fingerprintInput } from './fingerprint';

const HASH = 'a'.repeat(64);

describe('evalFingerprint (D19: what an eval pass is recorded against)', () => {
  it('is a sha-256 hex string', async () => {
    expect(await evalFingerprint(HASH)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is deterministic', async () => {
    expect(await evalFingerprint(HASH)).toBe(await evalFingerprint(HASH));
  });

  it('changes when the corpus content hash changes', async () => {
    expect(await evalFingerprint(HASH)).not.toBe(await evalFingerprint('b'.repeat(64)));
  });

  it('fingerprint changes with provider and model', async () => {
    const base = await evalFingerprint(HASH);
    expect(await evalFingerprint(HASH, { ...CHAT_CONFIG, model: `${CHAT_CONFIG.model}-other` })).not.toBe(base);
    // one model id on each of the three providers: the request body alone would not tell openai from openrouter
    const each = await Promise.all((['anthropic', 'openai', 'openrouter'] as const).map((provider) => evalFingerprint(HASH, { ...CHAT_CONFIG, model: 'same-model', provider })));
    expect(new Set(each).size).toBe(3);
  });

  it('fingerprint ignores prices', async () => {
    const dearer: ChatConfig = { ...CHAT_CONFIG, prices: { input: 99, output: 999, cacheRead: 9, cacheWrite: 99 } };
    expect(await evalFingerprint(HASH, dearer)).toBe(await evalFingerprint(HASH));
  });

  it('an anthropic config hashes exactly the request, as before providers (a recorded eval stays current)', () => {
    const cfg: ChatConfig = { ...CHAT_CONFIG, provider: 'anthropic' };
    expect(fingerprintInput(cfg).startsWith(`{"model":${JSON.stringify(cfg.model)},`)).toBe(true);
  });

  it('changes when max tokens change', async () => {
    expect(await evalFingerprint(HASH, { ...CHAT_CONFIG, maxTokens: LIMITS.maxTokens + 1 })).not.toBe(await evalFingerprint(HASH));
  });

  it('changes when the effort changes', async () => {
    const other: ChatConfig = { ...CHAT_CONFIG, effort: CHAT_CONFIG.effort === 'high' ? 'medium' : 'high' };
    expect(await evalFingerprint(HASH, other)).not.toBe(await evalFingerprint(HASH));
  });
});

describe('fingerprintInput (the text that is hashed)', () => {
  const text = fingerprintInput(CHAT_CONFIG);

  it('contains the real request: system prompt, tool schema and model', () => {
    expect(text).toContain('assistant on');
    expect(text).toContain('offer_handoff');
    expect(text).toContain(CHAT_CONFIG.model);
  });

  it('is built from a fixed sample, never from the owner corpus or a visitor question', () => {
    expect(fingerprintInput(CHAT_CONFIG)).toBe(text);
    expect(text).toContain('Sample Person');
  });
});
