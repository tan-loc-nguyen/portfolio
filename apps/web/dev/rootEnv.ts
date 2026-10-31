/**
 * How the web app sees the repo-root `.env.local` (README "Environment variables"):
 *  - Vite reads the root file through `envDir` and exposes ONLY `VITE_*` names to the browser;
 *  - `LOCAL_API_URL` (dev proxy) is read with an explicit `loadEnv(mode, root, ['LOCAL_API_'])`;
 *  - the build-time loader (app/content/load.server.ts) reads `process.env`, so the few names it needs are copied from the
 *    root file into `process.env` here, by exact name, and only when the process does not already define them
 *    (Vercel and the e2e suite set theirs in the process, and win). The rest of the root file (service keys, Anthropic
 *    keys, ...) is never loaded into the web process.
 */
export const BUILD_ENV_NAMES = ['CORPUS_SOURCE', 'CORPUS_READER_DATABASE_URL', 'SITE_URL', 'CORPUS_REQUIRE_ACTIVE'] as const;

/** `loadEnv` prefixes that cover every name in BUILD_ENV_NAMES (and nothing unrelated). */
export const BUILD_ENV_PREFIXES = ['CORPUS_', 'SITE_'];

/** Copies the allow-listed names from `fileEnv` into `target` when `target` has no value (not even an empty one) for them. */
export function applyBuildEnv(fileEnv: Record<string, string>, target: NodeJS.ProcessEnv): string[] {
  const applied: string[] = [];
  for (const name of BUILD_ENV_NAMES) {
    const value = fileEnv[name];
    if (value !== undefined && target[name] === undefined) {
      target[name] = value;
      applied.push(name);
    }
  }
  return applied;
}
