import { describe, expect, it } from 'vitest';
import { contrastRatio, readTokens, resolve, type ThemeName } from '../../test-support/tokens';

// This file is allowed to hold hex literals (with tokens.css): it pins the values D5/D31 fix verbatim.
const PINNED: Record<ThemeName, Record<string, string>> = {
  light: {
    '--bg': '#fdf6e3',
    '--bg2': '#eee8d5',
    '--fg': '#586e75',
    '--fg-strong': '#073642',
    '--accent': '#859900',
    '--slime-outline': '#0d4a73',
    '--slime-body': '#268bd2',
    '--slime-shade': '#4aa3e0',
    '--slime-highlight': '#cfe7f8',
    '--slime-eye': '#0d4a73',
  },
  dark: {
    '--bg': '#002b36',
    '--bg2': '#073642',
    '--fg': '#93a1a1',
    '--fg-strong': '#eee8d5',
    '--accent': '#859900',
    '--slime-outline': '#1a5f8f',
    '--slime-body': '#3b9de3',
    '--slime-shade': '#62b3ec',
    '--slime-highlight': '#e0f1fc',
    '--slime-eye': '#002b36',
  },
};

const themes = readTokens();

describe.each(['light', 'dark'] as const)('%s tokens', (theme) => {
  const map = themes[theme];

  it('has the values pinned by D5 and D31, verbatim', () => {
    for (const [name, value] of Object.entries(PINNED[theme])) expect(map[name], name).toBe(value);
    expect(map['--on-accent']).toBe('#002b36');
  });

  it('defines every token of the interface', () => {
    for (const name of ['--bg', '--bg2', '--fg', '--fg-strong', '--muted', '--line', '--accent', '--on-accent'])
      expect(map[name], name).toBeDefined();
    for (const part of ['outline', 'body', 'shade', 'highlight', 'eye']) expect(map[`--slime-${part}`]).toBeDefined();
  });

  // [foreground, background, minimum ratio]: 4.5 = WCAG AA for text; 3 = WCAG 1.4.11 for rules and borders.
  const PAIRS: [string, string, number][] = [
    ['--fg', '--bg', 4.5],
    ['--fg-strong', '--bg', 4.5],
    ['--fg-strong', '--bg2', 4.5],
    ['--muted', '--bg', 4.5],
    ['--fg-on-bg2', '--bg2', 4.5],
    ['--on-accent', '--accent', 4.5],
    ['--line', '--bg', 3],
    ['--slime-body', '--bg', 3],
  ];
  it.each(PAIRS)('%s on %s is at least %s:1', (fg, bg, min) => {
    const ratio = contrastRatio(resolve(map, fg), resolve(map, bg));
    expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(min);
  });
});

describe('contrastRatio', () => {
  it('matches known values', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
    // D5 states these figures.
    expect(contrastRatio('#586e75', '#fdf6e3')).toBeCloseTo(4.99, 2);
    expect(contrastRatio('#93a1a1', '#002b36')).toBeCloseTo(5.61, 2);
    expect(contrastRatio('#002b36', '#859900')).toBeCloseTo(4.69, 2);
  });
});

describe('--fg on --bg2 (documented D5 gap)', () => {
  it('is below AA in light (4.39:1), which is why panels use --fg-on-bg2', () => {
    expect(contrastRatio(themes.light['--fg']!, themes.light['--bg2']!)).toBeLessThan(4.5);
    expect(resolve(themes.light, '--fg-on-bg2')).toBe(themes.light['--fg-strong']);
    expect(contrastRatio(themes.dark['--fg']!, themes.dark['--bg2']!)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('shared tokens', () => {
  it('has the D7 pixel unit and the D10 motion tokens exactly', () => {
    expect(themes.root['--px']).toBe('3px');
    expect(themes.root['--frame']).toBe('40ms');
    expect(themes.root['--move']).toBe('240ms steps(6)');
    expect(themes.root['--blink']).toBe('1s steps(1)');
    expect(themes.root['--ping']).toBe('240ms steps(1) 2');
    // Task 8.2: stepped like the rest, every animation of the chat UI uses one of the tokens
    expect(themes.root['--flash']).toBe('480ms steps(4)');
    expect(themes.root['--nudge']).toBe('320ms steps(2) 3');
  });
});
