import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

// Root .env.local -> process.env for a few names only (process env wins); parseEnv like ops/env:sync, since Vite loadEnv expands `$`.
export const BUILD_ENV_NAMES = ['CORPUS_SOURCE', 'SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SITE_URL', 'CORPUS_REQUIRE_ACTIVE'] as const;
/** Dev only, never copied into process.env. */
const DEV_ENV_NAMES = ['LOCAL_API_URL'] as const;
const FILE_NAMES: readonly string[] = [...BUILD_ENV_NAMES, ...DEV_ENV_NAMES];

/** An unquoted `#` glued to text cuts the value: refuse (` # comment` is fine). */
export function assertNoTruncatedValues(text: string): void {
  for (const raw of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/.exec(raw);
    const name = match?.[1];
    const value = match?.[2] ?? '';
    if (name === undefined || !FILE_NAMES.includes(name)) continue;
    if (!/^['"`]/.test(value) && /\S#/.test(value)) {
      throw new Error(`${name} in .env.local contains an unquoted '#', which cuts the value there: put the whole value in single quotes`);
    }
  }
}

/** Allow-listed names of <root>/.env.local. */
export function readBuildEnvFile(root: string): Record<string, string> {
  const path = join(root, '.env.local');
  if (!existsSync(path)) return {};
  const text = readFileSync(path, 'utf8');
  assertNoTruncatedValues(text);
  const parsed = parseEnv(text);
  const out: Record<string, string> = {};
  for (const name of FILE_NAMES) {
    const value = parsed[name];
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** Copies names the target lacks (even empty counts as set). */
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
