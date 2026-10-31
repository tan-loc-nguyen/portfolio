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

/** `http://127.0.0.1[:port]`, `http://localhost[:port]` or `http://[::1][:port]`, optionally with a single trailing slash. */
const LOOPBACK_BASE_URL = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?\/?$/;

/** A RegExp that never matches (not even the empty string): "no preview origins". */
const MATCH_NOTHING = /(?!)/;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * `ALLOWED_ORIGINS`: comma-separated exact origins (`https://tan.dev,http://localhost:5173`). Each entry must be the canonical
 * origin of itself (scheme + host [+ non-default port]; `http` only for loopback hosts): no path, no trailing slash, no wildcard, no credentials, lower case.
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
    if (url.protocol === 'http:' && !LOOPBACK_HOSTS.has(url.hostname)) {
      throw new EnvError('ALLOWED_ORIGINS', 'http is allowed only for localhost, 127.0.0.1 and [::1]; use https');
    }
  }
  return entries;
}

const SLUG = '[a-z0-9]+(?:-[a-z0-9]+)*';
/** The ONE accepted spelling of PREVIEW_ORIGIN_PATTERN (the middle part must be exactly the text `[a-z0-9-]+`). */
const PREVIEW_SHAPE = new RegExp(String.raw`^\^https://(${SLUG})-\[a-z0-9-\]\+-(${SLUG})\\\.vercel\\\.app\$$`);

/**
 * `PREVIEW_ORIGIN_PATTERN` (Vercel preview deployments): unset or blank means NO preview origins. Otherwise the TEXT must be
 * exactly `^https://<project>-[a-z0-9-]+-<team>\.vercel\.app$` with literal lower-case slugs, e.g.
 * `^https://myproject-[a-z0-9-]+-myteam\.vercel\.app$`. The text is parsed structurally and the matcher is REBUILT from the
 * two extracted literals; the supplied string is never compiled, so alternation, lookaheads, wildcards or any other regex
 * feature cannot get through. The caller matches the whole origin against the result.
 */
export function parsePreviewPattern(raw: string | undefined): RegExp {
  const source = (raw ?? '').trim();
  if (source === '') return MATCH_NOTHING;
  const match = PREVIEW_SHAPE.exec(source);
  if (match === null) {
    throw new EnvError('PREVIEW_ORIGIN_PATTERN', String.raw`must be exactly ^https://<project>-[a-z0-9-]+-<team>\.vercel\.app$ with literal lower-case project and team slugs`);
  }
  const [, project, team] = match;
  // Slugs are [a-z0-9-] only (checked above), so nothing needs escaping.
  return new RegExp(String.raw`^https://${project}-[a-z0-9-]+-${team}\.vercel\.app$`);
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
  // The Anthropic SDK honours ANTHROPIC_BASE_URL by itself. Tests use that to talk to a fake server on this machine; anywhere
  // else it would redirect the paid API key. So it is accepted only when unset or a loopback http URL (whatever the platform
  // markers say), and never on the hosted platform (SB_REGION exists only there, per the docs). An EMPTY value counts as
  // unset (the SDK ignores it too), so a stray `ANTHROPIC_BASE_URL=` line in an env file is harmless.
  const baseUrl = getEnv('ANTHROPIC_BASE_URL');
  if (baseUrl !== undefined && baseUrl !== '' && (!LOOPBACK_BASE_URL.test(baseUrl) || getEnv('SB_REGION') !== undefined)) {
    throw new EnvError('ANTHROPIC_BASE_URL', 'must be unset (it is only for local tests, with a loopback http URL, and never on the hosted platform)');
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
