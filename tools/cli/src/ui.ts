// The terminal prompts.
import { confirm, isCancel, multiselect, password, select, text } from '@clack/prompts';
import { tidy } from './output';
import { CancelledError, type Prompts } from './step';

// clack returns a symbol on cancel, which is truthy: it must never pass as an answer
async function answer<T>(prompt: Promise<T>): Promise<Exclude<T, symbol>> {
  const value = await prompt;
  if (isCancel(value)) throw new CancelledError();
  return value as Exclude<T, symbol>;
}

// long questions are split and wrapped like every other message
const laid = (message: string) => tidy(message, Math.max(20, Math.min((process.stdout.columns ?? 80) - 4, 96)));

export const clackPrompts: Prompts = {
  confirm: (message, initialValue) => answer(confirm({ message: laid(message), initialValue })),
  select: <T extends string>(message: string, options: Array<{ value: T; label: string; hint?: string }>, initialValue?: T) =>
    answer(select<string>({ message: laid(message), options, ...(initialValue !== undefined && { initialValue }) })) as Promise<T>,
  multiselect: <T extends string>(message: string, options: Array<{ value: T; label: string; hint?: string }>) =>
    answer(multiselect<string>({ message: laid(message), options, required: true })) as Promise<T[]>,
  text: (message, fallback) => answer(text({ message: laid(message), placeholder: fallback, defaultValue: fallback })),
  password: async (message) => (await answer(password({ message: laid(message) }))) ?? '',
};
