// What to make on a provider's site before pasting it: shown above the hidden prompt. Names only, never a value.

const LASTS = 'If you give it an expiry date, replace it before then, or deploys start to fail. Keep a copy in your password manager.';

const lines = (name: string, ...help: string[]) => [`Before you paste ${name}:`, ...help.map((line) => `  ${line}`)].join('\n');

const PROVIDERS: Record<string, string[]> = {
  ANTHROPIC: [
    'Create it at https://platform.claude.com/settings/keys.',
    'A key belongs to the workspace you make it in: use one for this site and set a monthly spend limit on it.',
  ],
  OPENAI: [
    "Create it on your OpenAI account's API keys page.",
    'It has to call the Responses API (/v1/responses) and list models (/v1/models): if you restrict the key, allow both.',
    'Set a spending limit if your account offers one.',
  ],
  OPENROUTER: ["Create it on your OpenRouter account's Keys page.", 'Set a credit limit on the key if your account offers one.'],
};

export function keyHelp(name: string): string | null {
  if (name === 'SUPABASE_ACCESS_TOKEN') {
    return lines(
      name,
      'Create a scoped token for this project only at https://supabase.com/dashboard/account/tokens.',
      'Give it these four permissions and leave every other one off:',
      '  Project Settings: Read',
      '  Connection Pooling: Read',
      '  Edge Function Secrets: Read-write',
      '  Edge Functions: Read-write',
      `GitHub deploys with it. ${LASTS}`,
    );
  }
  if (name === 'VERCEL_TOKEN') {
    return lines(name, 'Create it at https://vercel.com/account/tokens.', 'Scope: the team that holds your project (on a personal account, your own).', `GitHub deploys with it. ${LASTS}`);
  }
  const key = /^(ANTHROPIC|OPENAI|OPENROUTER)(_EVAL)?_API_KEY$/.exec(name);
  if (!key) return null;
  return lines(name, ...PROVIDERS[key[1]!]!, ...(key[2] ? ["Make it separate from the live site's key, so test runs do not use up its limits."] : []));
}

/** The help, if there is any, said just before the prompt. */
export function explainKey(ctx: { interactive: boolean; log(line: string): void }, name: string): void {
  const help = keyHelp(name);
  if (ctx.interactive && help !== null) ctx.log(help);
}
