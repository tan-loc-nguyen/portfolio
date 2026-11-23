import { afterEach, describe, expect, it, vi } from 'vitest';
import { CancelledError } from './step';
import { clackPrompts } from './ui';

const clack = vi.hoisted(() => ({ cancelled: Symbol('cancel'), confirm: vi.fn(), select: vi.fn(), text: vi.fn() }));
vi.mock('@clack/prompts', () => ({ confirm: clack.confirm, select: clack.select, text: clack.text, isCancel: (value: unknown) => value === clack.cancelled }));
afterEach(() => vi.resetAllMocks());

describe('clackPrompts', () => {
  it.each([
    ['confirm', () => clackPrompts.confirm('go?', false)],
    ['select', () => clackPrompts.select('which?', [{ value: 'a', label: 'A' }])],
    ['text', () => clackPrompts.text('name?', 'site')],
  ] as const)('%s throws instead of returning the cancel symbol (it would read as yes)', async (name, ask) => {
    clack[name].mockResolvedValue(clack.cancelled);
    await expect(ask()).rejects.toThrow(CancelledError);
  });

  it('passes the default of a confirm through', async () => {
    clack.confirm.mockResolvedValue(false);
    expect(await clackPrompts.confirm('install?', false)).toBe(false);
    expect(clack.confirm).toHaveBeenCalledWith({ message: 'install?', initialValue: false });
  });
});
