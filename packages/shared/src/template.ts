// Runtime-neutral (Node, Deno, browser): `{{name}}` placeholders in the content files (system prompt, UI copy).
/** The only placeholders the system prompt may contain (`pnpm content:build` rejects any other). */
export const PROMPT_PLACEHOLDERS = ['name'] as const;

const PLACEHOLDER = /\{\{(\w+)\}\}/g;

/** The placeholder names used in `text`, in order of appearance (repeats included). */
export function placeholdersOf(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((m) => m[1] as string);
}

/** Problems with the braces of `text`: a name outside `allowed`, or a `{{` / `}}` that is not a whole `{{word}}`. */
export function placeholderProblems(text: string, allowed: readonly string[]): string[] {
  const problems: string[] = [];
  for (const name of new Set(placeholdersOf(text))) {
    if (!allowed.includes(name)) problems.push(`unknown placeholder {{${name}}} (allowed: ${allowed.length === 0 ? 'none' : allowed.map((a) => `{{${a}}}`).join(', ')})`);
  }
  if (/\{\{|\}\}/.test(text.replace(PLACEHOLDER, ''))) problems.push('a "{{" or "}}" that is not a whole {{word}} placeholder');
  return problems;
}

/** Replaces every `{{name}}` with its value; a placeholder without a value is a programming error and throws. */
export function fillTemplate(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(PLACEHOLDER, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`fillTemplate: no value for {{${name}}}`);
    return String(value);
  });
}
