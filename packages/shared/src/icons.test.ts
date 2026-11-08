import { describe, expect, it } from 'vitest';
import { TECH_ICONS, techIconId } from './icons';

describe('techIconId', () => {
  it('maps every tech name to its icon', () => {
    expect(Object.keys(TECH_ICONS)).toHaveLength(27);
    expect(techIconId('TypeScript')).toBe('typescript');
    expect(techIconId('SQL')).toBe('database');
    expect(techIconId('Datadog')).toBe('dog');
    expect(techIconId('Unix/Linux')).toBe('linux');
    expect(techIconId('Codex')).toBe('openai');
    expect(techIconId('Claude Code')).toBe('claude');
    expect(techIconId('React Native')).toBe('react');
  });
  it('ignores case and surrounding space but needs the whole name', () => {
    expect(techIconId('  typescript ')).toBe('typescript');
    expect(techIconId('REACT')).toBe('react');
    expect(techIconId('c++')).toBe('cplusplus');
    expect(techIconId('Python (scripting only)')).toBeUndefined();
    expect(techIconId('React Router')).toBeUndefined();
  });
  it('has nothing for a concept tag or an unknown name', () => {
    for (const name of ['WebSocket', 'SSE', 'REST APIs', 'Terraform', '']) expect(techIconId(name), name).toBeUndefined();
  });
});
