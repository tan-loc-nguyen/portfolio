// Environment parsing and validation for the chat function (D28). Pure and runtime-neutral: `getEnv` is injected
// (index.ts passes `Deno.env.get`), so Vitest covers every rule.
//
// Every error names the VARIABLE and never echoes a value (a salt, a key, an origin list or even a JSON parser message could
// carry a secret), so an error is safe to log and to show in the deploy logs.

export class EnvError extends Error {
  readonly variable: string;
  constructor(variable: string, problem: string) {
    super(`invalid environment: ${variable} ${problem}`);
    this.name = 'EnvError';
    this.variable = variable;
  }
}

export type ChatEnv = {
  supabaseUrl: string;
  /** The service-role / secret key. Never log it. */
  serviceKey: string;
  anthropicApiKey: string;
  ipHashSalt: string;
  allowedOrigins: string[];
  /** Matches nothing when PREVIEW_ORIGIN_PATTERN is unset. */
  previewOriginPattern: RegExp;
};

export type GetEnv = (name: string) => string | undefined;

export const MIN_SALT_LENGTH = 16;

/** A RegExp that never matches (not even the empty string): "no preview origins". */
const MATCH_NOTHING = /(?!)/;

/**
 * `ALLOWED_ORIGINS`: comma-separated exact origins (`https://tan.dev,http://localhost:5173`). Each entry must be the canonical
 * origin of itself (scheme + host [+ non-default port]): no path, no trailing slash, no wildcard, no credentials, lower case.
 */
export function parseAllowedOrigins(raw: string | undefined): string[] {
  const entries = (raw ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  if (entries.length === 0) throw new EnvError('ALLOWED_ORIGINS', 'must list at least one origin');
  for (const entry of entries) {
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      throw new EnvError('ALLOWED_ORIGINS', 'has an entry that is not an absolute origin');
    }
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.origin !== entry || entry.includes('*')) {
      throw new EnvError('ALLOWED_ORIGINS', 'entries must be exact http(s) origins (no wildcard, path, trailing slash or credentials)');
    }
  }
  return entries;
}

/**
 * `PREVIEW_ORIGIN_PATTERN` (Vercel preview deployments): unset or blank means NO preview origins. Otherwise the pattern must
 * be anchored (`^https://` ... `$`), name `\.vercel\.app`, and compile. The caller matches the whole origin against it.
 */
export function parsePreviewPattern(raw: string | undefined): RegExp {
  const source = (raw ?? '').trim();
  if (source === '') return MATCH_NOTHING;
  if (!source.startsWith('^https://') || !source.endsWith('$') || !source.includes(String.raw`\.vercel\.app`)) {
    throw new EnvError('PREVIEW_ORIGIN_PATTERN', String.raw`must start with ^https://, end with $ and contain \.vercel\.app`);
  }
  try {
    return new RegExp(source);
  } catch {
    throw new EnvError('PREVIEW_ORIGIN_PATTERN', 'is not a valid regular expression');
  }
}

/** `IP_HASH_SALT`: an unsalted or short-salted IP hash can be reversed by enumeration (D18). */
export function parseSalt(raw: string | undefined): string {
  if (raw === undefined || raw.length < MIN_SALT_LENGTH) {
    throw new EnvError('IP_HASH_SALT', `must be set and at least ${MIN_SALT_LENGTH} characters`);
  }
  return raw;
}

function nonEmpty(getEnv: GetEnv, name: string): string {
  const value = getEnv(name);
  if (value === undefined || value.trim() === '') throw new EnvError(name, 'must be set');
  return value;
}

/**
 * The key the function uses to call PostgREST. Current docs (Environment variables, 2026-11): `SUPABASE_SECRET_KEYS` is a JSON
 * dictionary keyed by key name (`default`); the legacy `SUPABASE_SERVICE_ROLE_KEY` keeps working until the end of 2026.
 * Prefer the dictionary, fall back to the legacy variable, parse defensively (the parser's message quotes its input, so it is
 * discarded).
 */
export function resolveServiceKey(getEnv: GetEnv): string {
  const dict = getEnv('SUPABASE_SECRET_KEYS');
  if (dict !== undefined && dict.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(dict);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const value = (parsed as Record<string, unknown>)['default'];
        if (typeof value === 'string' && value !== '') return value;
      }
    } catch {
      // fall through to the legacy variable
    }
  }
  const legacy = getEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy !== undefined && legacy.trim() !== '') return legacy;
  throw new EnvError('SUPABASE_SECRET_KEYS', 'has no usable "default" key and SUPABASE_SERVICE_ROLE_KEY is not set');
}

/** Reads and validates the whole function environment; throws `EnvError` (variable name only) on the first problem. */
export function readChatEnv(getEnv: GetEnv): ChatEnv {
  const supabaseUrl = nonEmpty(getEnv, 'SUPABASE_URL');
  if (!/^https?:\/\/[^\s]+$/.test(supabaseUrl)) throw new EnvError('SUPABASE_URL', 'must be an http(s) URL');
  // The Anthropic SDK honours ANTHROPIC_BASE_URL by itself. Tests use that to talk to a fake server; in production it would
  // redirect the paid API key. SB_REGION exists only on the hosted platform (docs), so refuse the combination.
  if (getEnv('SB_REGION') !== undefined && getEnv('ANTHROPIC_BASE_URL') !== undefined) {
    throw new EnvError('ANTHROPIC_BASE_URL', 'must not be set on the hosted platform');
  }
  return {
    supabaseUrl,
    serviceKey: resolveServiceKey(getEnv),
    anthropicApiKey: nonEmpty(getEnv, 'ANTHROPIC_API_KEY'),
    ipHashSalt: parseSalt(getEnv('IP_HASH_SALT')),
    allowedOrigins: parseAllowedOrigins(getEnv('ALLOWED_ORIGINS')),
    previewOriginPattern: parsePreviewPattern(getEnv('PREVIEW_ORIGIN_PATTERN')),
  };
}
