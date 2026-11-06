/** Platform-provided: code reads them, nobody sets them. */
export const PLATFORM_PROVIDED = [
  'SB_REGION', 'SUPABASE_SECRET_KEYS', // Edge runtime
  'CI', 'VERCEL', 'VERCEL_URL', 'VERCEL_PROJECT_PRODUCTION_URL',
  'NODE_ENV', 'DEV', 'PROD', 'MODE', 'SSR', 'BASE_URL', // Node / Vite built-ins
] as const;

/** Test and build-mode knobs, never in .env.local. */
export const TOOLING_ONLY = [
  'UI_SHOWCASE', 'INTEGRATION_FAKE_HOST', 'GAME_SHOT_DIR', 'CHAT_SHOT_DIR', 'UI_SHOT_DIR',
  'API_URL', 'SERVICE_ROLE_KEY', // `supabase status --env` output
  'ANTHROPIC_BASE_URL', // only tests set it
] as const;

/** Replaced names: [name, what to use instead]. */
export const REMOVED_NAMES: readonly (readonly [string, string])[] = [
  ['VITE_CHAT_ENDPOINT', 'use VITE_FUNCTIONS_URL (the functions base URL, without /chat) and optionally VITE_FUNCTIONS_REGION'],
  ['CHAT_DEV_PROXY_TARGET', 'use LOCAL_API_URL (the local Supabase API origin)'],
  ['CORPUS_REQUIRE_ACTIVE', 'use CORPUS_SOURCE=active-required'],
  ['ANTHROPIC_BASE_URL', 'delete it: only the test harness sets it (it redirects the paid key)'],
  ['SUPABASE_INTEGRATION', 'delete it: `pnpm test:integration` sets it itself'],
  ['CORPUS_READER_DATABASE_URL', 'use SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY (the publishable key reads the active corpus)'],
];
