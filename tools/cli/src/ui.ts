// The terminal prompts.
import { confirm, isCancel, multiselect, password, select, text } from '@clack/prompts';
import { CancelledError, type Prompts } from './step';

// clack returns a symbol on cancel, which is truthy: it must never pass as an answer
async function answer<T>(prompt: Promise<T>): Promise<Exclude<T, symbol>> {
  const value = await prompt;
  if (isCancel(value)) throw new CancelledError();
  return value as Exclude<T, symbol>;
}

export const clackPrompts: Prompts = {
  confirm: (message, initialValue) => answer(confirm({ message, initialValue })),
  select: <T extends string>(message: string, options: Array<{ value: T; label: string; hint?: string }>) =>
    answer(select<string>({ message, options })) as Promise<T>,
  multiselect: <T extends string>(message: string, options: Array<{ value: T; label: string; hint?: string }>) =>
    answer(multiselect<string>({ message, options, required: true })) as Promise<T[]>,
  text: (message, fallback) => answer(text({ message, placeholder: fallback, defaultValue: fallback })),
  password: async (message) => (await answer(password({ message }))) ?? '',
};
