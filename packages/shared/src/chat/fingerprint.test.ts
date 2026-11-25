import { describe, expect, it } from 'vitest';
import { CITATION_MARKERS_TEMPLATE } from '../generated/prompt';
import { fillTemplate } from '../template';
import { LIMITS } from '../limits';
import { CHAT_CONFIG } from './config';
import type { ChatConfig } from './config';
import { evalFingerprint, fingerprintInput } from './fingerprint';
import type { ClaudeRequest } from './prompt';
import { claudeCallOptions } from './providers/anthropic';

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

  it('a marker provider’s fingerprint covers the marker instructions and the plain-text documents; Claude’s covers neither', () => {
    for (const provider of ['openai', 'openrouter'] as const) {
      const text = fingerprintInput({ ...CHAT_CONFIG, provider });
      expect(text).toContain(JSON.stringify(fillTemplate(CITATION_MARKERS_TEMPLATE, { name: 'Sample' })).slice(1, -1));
      expect(text).toContain('<document slug=\\"profile\\" type=\\"profile\\">');
      expect(text).toContain('Sample body.');
      expect(text).toContain('offer_handoff');
    }
    const claude = fingerprintInput({ ...CHAT_CONFIG, provider: 'anthropic' });
    expect(claude).not.toContain('[[slug-of-the-document]]');
    expect(claude).not.toContain('<document slug');
  });

  it('openrouter’s data policy is part of the fingerprint: it changes which upstreams answer', () => {
    expect(fingerprintInput({ ...CHAT_CONFIG, provider: 'openrouter' })).toContain('"data_collection":"deny"');
    expect(fingerprintInput({ ...CHAT_CONFIG, provider: 'openai' })).not.toContain('data_collection');
  });

  it('fingerprint ignores prices', async () => {
    const dearer: ChatConfig = { ...CHAT_CONFIG, prices: { input: 99, output: 999, cacheRead: 9, cacheWrite: 99 } };
    expect(await evalFingerprint(HASH, dearer)).toBe(await evalFingerprint(HASH));
  });

  it.each(['openai', 'openrouter'] as const)('%s: prices never change the fingerprint, though openrouter sends them as max_price', async (provider) => {
    const cfg: ChatConfig = { ...CHAT_CONFIG, provider };
    const dearer: ChatConfig = { ...cfg, prices: { input: 99, output: 999, cacheRead: 9, cacheWrite: 99 } };
    expect(await evalFingerprint(HASH, dearer)).toBe(await evalFingerprint(HASH, cfg));
    expect(fingerprintInput(dearer)).not.toContain('max_price');
    // the hashed body is the one from before max_price, so a recorded eval stays valid
    expect((JSON.parse(fingerprintInput(cfg)) as { body: unknown }).body).toEqual(provider === 'openrouter' ? { provider: { data_collection: 'deny' } } : {});
  });

  it('an anthropic config hashes the request and what now shapes the wire: the call options, the version header and the library', () => {
    const cfg: ChatConfig = { ...CHAT_CONFIG, provider: 'anthropic' };
    const hashed = JSON.parse(fingerprintInput(cfg)) as Record<string, unknown>;
    expect(Object.keys(hashed)).toEqual(['request', 'call', 'library', 'headers']);
    const request = hashed['request'] as ClaudeRequest;
    expect(request).toMatchObject({ model: cfg.model, max_tokens: cfg.maxTokens });
    expect(hashed['call']).toEqual(JSON.parse(JSON.stringify(claudeCallOptions(request))));
    expect(hashed).toMatchObject({ library: '@ai-sdk/anthropic', headers: { 'anthropic-version': '2026-10-21' } });
  });

  it('changes when max tokens change', async () => {
    expect(await evalFingerprint(HASH, { ...CHAT_CONFIG, maxTokens: LIMITS.maxTokens + 1 })).not.toBe(await evalFingerprint(HASH));
  });

  it('changes when the effort changes', async () => {
    // effort is for anthropic only, whatever model.yaml picks
    const base: ChatConfig = { ...CHAT_CONFIG, provider: 'anthropic' };
    const other: ChatConfig = { ...base, effort: base.effort === 'high' ? 'medium' : 'high' };
    expect(await evalFingerprint(HASH, other)).not.toBe(await evalFingerprint(HASH, base));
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
