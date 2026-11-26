import { afterEach, describe, expect, it, vi } from 'vitest';
import { CancelledError } from './step';
import { clackPrompts } from './ui';

const clack = vi.hoisted(() => ({ cancelled: Symbol('cancel'), confirm: vi.fn(), select: vi.fn(), multiselect: vi.fn(), text: vi.fn(), password: vi.fn() }));
vi.mock('@clack/prompts', () => ({ confirm: clack.confirm, select: clack.select, multiselect: clack.multiselect, text: clack.text, password: clack.password, isCancel: (value: unknown) => value === clack.cancelled }));
afterEach(() => vi.resetAllMocks());

describe('clackPrompts', () => {
  it.each([
    ['confirm', () => clackPrompts.confirm('go?', false)],
    ['select', () => clackPrompts.select('which?', [{ value: 'a', label: 'A' }])],
    ['text', () => clackPrompts.text('name?', 'site')],
    ['password', () => clackPrompts.password('secret?')],
    ['multiselect', () => clackPrompts.multiselect('which ones?', [{ value: 'a', label: 'A' }])],
  ] as const)('%s throws instead of returning the cancel symbol (it would read as yes)', async (name, ask) => {
    clack[name].mockResolvedValue(clack.cancelled);
    await expect(ask()).rejects.toThrow(CancelledError);
  });

  it('an empty hidden answer is an empty string, which a step can refuse', async () => {
    clack.password.mockResolvedValue(undefined);
    expect(await clackPrompts.password('secret?')).toBe('');
  });

  it('passes the default of a confirm through', async () => {
    clack.confirm.mockResolvedValue(false);
    expect(await clackPrompts.confirm('install?', false)).toBe(false);
    expect(clack.confirm).toHaveBeenCalledWith({ message: 'install?', initialValue: false });
  });
});
