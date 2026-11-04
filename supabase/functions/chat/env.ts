// Env parsing and validation for the chat function (D28); `getEnv` is injected so Vitest covers every rule.
// Errors name the VARIABLE, never a value (even a parser message could carry a secret).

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
  /** Never log. */
  serviceKey: string;
  anthropicApiKey: string;
  ipHashSalt: string;
  allowedOrigins: string[];
  /** Matches nothing when unset. */
  previewOriginPattern: RegExp;
};

export type GetEnv = (name: string) => string | undefined;

export const MIN_SALT_LENGTH = 16;

/** Loopback http base URL with an optional port and single trailing slash. */
const LOOPBACK_BASE_URL = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?\/?$/;

/** Never matches (not even the empty string). */
const MATCH_NOTHING = /(?!)/;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Comma-separated canonical origins (no path, wildcard, credentials; http only for loopback). */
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
/** The one accepted spelling of PREVIEW_ORIGIN_PATTERN. */
const PREVIEW_SHAPE = new RegExp(String.raw`^\^https://(${SLUG})-\[a-z0-9-\]\+-(${SLUG})\\\.vercel\\\.app\$$`);

/** Unset/blank: no preview origins. Else exact `^https://<project>-[a-z0-9-]+-<team>\.vercel\.app$`, matcher rebuilt from the slugs. */
export function parsePreviewPattern(raw: string | undefined): RegExp {
  const source = (raw ?? '').trim();
  if (source === '') return MATCH_NOTHING;
  const match = PREVIEW_SHAPE.exec(source);
  if (match === null) {
    throw new EnvError('PREVIEW_ORIGIN_PATTERN', String.raw`must be exactly ^https://<project>-[a-z0-9-]+-<team>\.vercel\.app$ with literal lower-case project and team slugs`);
  }
  const [, project, team] = match;
  // slugs are [a-z0-9-] only, nothing to escape
  return new RegExp(String.raw`^https://${project}-[a-z0-9-]+-${team}\.vercel\.app$`);
}

/** An unsalted or short-salted IP hash can be reversed by enumeration (D18). */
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

/** `SUPABASE_SECRET_KEYS` (key `default`), else legacy `SUPABASE_SERVICE_ROLE_KEY` (valid to end of 2026); parser message discarded. */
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

/** Throws `EnvError` (variable name only) on the first problem. */
export function readChatEnv(getEnv: GetEnv): ChatEnv {
  const supabaseUrl = nonEmpty(getEnv, 'SUPABASE_URL');
  if (!/^https?:\/\/[^\s]+$/.test(supabaseUrl)) throw new EnvError('SUPABASE_URL', 'must be an http(s) URL');
  // ANTHROPIC_BASE_URL would redirect the paid key: loopback http only, never on the hosted platform (SB_REGION)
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
