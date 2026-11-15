import { describe, expect, it } from 'vitest';
import { closesHelp } from './helpKey';

const key = (k: string, extra: Partial<Parameters<typeof closesHelp>[0]> = {}) => ({ key: k, repeat: false, ctrlKey: false, metaKey: false, altKey: false, ...extra });

describe('closesHelp: which key presses close the how-to-play box', () => {
  it('any real key does, game key or not', () => {
    for (const k of ['ArrowRight', ' ', 'q', 'Enter', 'Tab', 'F5', '7']) expect(closesHelp(key(k)), k).toBe(true);
  });

  it('Esc does not (it exits the game)', () => {
    expect(closesHelp(key('Escape'))).toBe(false);
  });

  it('a modifier pressed alone does not', () => {
    for (const k of ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph']) expect(closesHelp(key(k)), k).toBe(false);
  });

  it('a shortcut (Ctrl, Cmd or Alt with a key) does not', () => {
    expect(closesHelp(key('r', { metaKey: true }))).toBe(false);
    expect(closesHelp(key('l', { ctrlKey: true }))).toBe(false);
    expect(closesHelp(key('Tab', { altKey: true }))).toBe(false);
  });

  it('a held key repeating does not', () => {
    expect(closesHelp(key('Enter', { repeat: true }))).toBe(false);
  });
});
