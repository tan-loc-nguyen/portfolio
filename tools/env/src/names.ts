/** Platform-provided: code reads them, nobody sets them. */
export const PLATFORM_PROVIDED = [
  'SB_REGION', 'SUPABASE_SECRET_KEYS', // Edge runtime
  'CI', 'GITHUB_ACTIONS', 'VERCEL', 'VERCEL_URL', 'VERCEL_PROJECT_PRODUCTION_URL',
  'NODE_ENV', 'DEV', 'PROD', 'MODE', 'SSR', 'BASE_URL', // Node / Vite built-ins
] as const;

/** Test and build-mode knobs, never in .env.local. */
export const TOOLING_ONLY = [
  'UI_SHOWCASE', 'GAME_SHOT_DIR', 'CHAT_SHOT_DIR', 'UI_SHOT_DIR',
  'API_URL', 'SERVICE_ROLE_KEY', // keys of `supabase status` JSON output
  'ANTHROPIC_BASE_URL', // only tests set it
  'GIT_SSH_COMMAND', 'GIT_SSH', // git's own: `pnpm portfolio` keeps the user's ssh command when it pushes
  'SUPABASE_DB_PASSWORD', // `pnpm portfolio` reads it once, without a terminal, when it creates or saves a project's password
] as const;

/** Replaced names: [name, what to use instead]. */
export const REMOVED_NAMES: readonly (readonly [string, string])[] = [
  ['VITE_CHAT_ENDPOINT', 'use SUPABASE_URL (the chat base is derived: <SUPABASE_URL>/functions/v1)'],
  ['CHAT_DEV_PROXY_TARGET', 'use SUPABASE_URL (the local API origin: `vite dev` proxies /functions/v1 to it)'],
  ['CORPUS_REQUIRE_ACTIVE', 'removed: the build picks the corpus from where it runs'],
  ['CORPUS_SOURCE', 'removed: the build picks the corpus from where it runs'],
  ['VERCEL_DEPLOY_HOOK_URL', 'delete it: the CLI reads the deploy hook from your Vercel project'],
  ['PREVIEW_ORIGIN_PATTERN', 'delete it: preview deployments are gone (the chat accepts only ALLOWED_ORIGINS)'],
  ['ANTHROPIC_BASE_URL', 'delete it: only the test harness sets it (it redirects the paid key)'],
  ['SUPABASE_INTEGRATION', 'delete it: `pnpm test:integration` sets it itself'],
  ['CORPUS_READER_DATABASE_URL', 'use SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (they read the active corpus)'],
  ['VITE_FUNCTIONS_URL', 'use SUPABASE_URL (the chat base is derived: <SUPABASE_URL>/functions/v1)'],
  ['VITE_FUNCTIONS_REGION', 'delete it: region pinning was removed'],
  ['LOCAL_API_URL', 'use SUPABASE_URL (a loopback URL makes `vite dev` proxy /functions/v1 to it)'],
  ['SUPABASE_PUBLISHABLE_KEY', 'use SUPABASE_SERVICE_ROLE_KEY (the build and eval read the active corpus with it)'],
];
