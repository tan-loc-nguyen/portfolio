// Names that are known to the tooling but are deliberately NOT variables of the template.

/** Provided by a platform (Supabase, Vercel, CI, Node, Vite): code may read them, nobody sets them. */
export const PLATFORM_PROVIDED = [
  'SB_REGION', 'SUPABASE_SECRET_KEYS', // Supabase Edge Functions runtime
  'CI', 'VERCEL', 'VERCEL_URL', 'VERCEL_PROJECT_PRODUCTION_URL', // CI / Vercel build
  'NODE_ENV', 'DEV', 'PROD', 'MODE', 'SSR', 'BASE_URL', // Node and Vite built-ins (import.meta.env.DEV, ...)
] as const;

/** Knobs of the test harness and the build modes: set by scripts or a developer's command line, never in .env.local. */
export const TOOLING_ONLY = [
  'UI_SHOWCASE', // e2e showcase build (apps/web)
  'INTEGRATION_FAKE_HOST', // integration harness
  'GAME_SHOT_DIR', 'CHAT_SHOT_DIR', 'UI_SHOT_DIR', // e2e screenshot output folders
  'API_URL', 'SERVICE_ROLE_KEY', // keys of `supabase status --env` output (a parsed local object that is also called `env`)
  'ANTHROPIC_BASE_URL', // fake-Anthropic override: only tests set it; the function keeps its loopback guard
] as const;

/**
 * Names that were replaced. Code may still mention them to fail fast, and `env:check` tells the owner when a
 * root `.env.local` still has one. [name, what to do instead].
 */
export const REMOVED_NAMES: readonly (readonly [string, string])[] = [
  ['VITE_CHAT_ENDPOINT', 'use VITE_FUNCTIONS_URL (the functions base URL, without /chat) and optionally VITE_FUNCTIONS_REGION'],
  ['CHAT_DEV_PROXY_TARGET', 'use LOCAL_API_URL (the local Supabase API origin)'],
  ['CORPUS_REQUIRE_ACTIVE', 'use CORPUS_SOURCE=active-required'],
  ['ANTHROPIC_BASE_URL', 'delete it: only the test harness sets it (it redirects the paid key)'],
  ['SUPABASE_INTEGRATION', 'delete it: `pnpm test:integration` sets it itself'],
];
