// Request-level helpers for the chat function: identity (client IP, IP hash), origin check and body parsing.
// Runtime-neutral (Node and Deno): web-standard APIs only, no Deno globals, no node: imports.

/**
 * The ONE header the client IP is read from (D18, D32). Hosted Supabase Edge Functions sit behind Cloudflare, which sets
 * `cf-connecting-ip` itself (a value the client sends is overwritten, not appended), unlike `x-forwarded-for`, whose
 * leading entries a client controls. Supabase documents `cf-connecting-ip` and `x-real-ip` as the gateway-added request
 * headers that carry the visitor's address, but not how a client-sent copy is handled: NEEDS DEPLOYED VERIFICATION
 * (Task 6.3 / 11): call the deployed function with a forged `cf-connecting-ip`, `x-real-ip` and `x-forwarded-for`
 * and check which one the function sees. If this header is missing there, every request gets 400 (fail closed).
 */
export const CLIENT_IP_HEADER = 'cf-connecting-ip';

/** The JSON body is `{ sessionId, message }` with a message of at most 500 characters: 4 KB is generous and bounds the read. */
export const MAX_BODY_BYTES = 4096;

const IPV4 = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/;

function parseIPv4(text: string): number[] | null {
  if (!IPV4.test(text)) return null;
  const octets = text.split('.').map(Number);
  return octets.every((o) => o <= 255) ? octets : null;
}

/** Eight 16-bit groups of an IPv6 literal (`::` expanded, an embedded dotted IPv4 tail converted), or null if malformed. */
function parseIPv6(text: string): number[] | null {
  if (!/^[0-9a-fA-F:.]+$/.test(text) || !text.includes(':')) return null;
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side: string, allowIPv4Tail: boolean): number[] | null => {
    if (side === '') return [];
    const parts = side.split(':');
    const groups: number[] = [];
    for (const [i, part] of parts.entries()) {
      if (allowIPv4Tail && i === parts.length - 1 && part.includes('.')) {
        const v4 = parseIPv4(part);
        if (!v4) return null;
        groups.push(v4[0]! * 256 + v4[1]!, v4[2]! * 256 + v4[3]!);
      } else if (/^[0-9a-fA-F]{1,4}$/.test(part)) {
        groups.push(parseInt(part, 16));
      } else {
        return null;
      }
    }
    return groups;
  };
  const head = parseSide(halves[0] ?? '', halves.length === 1);
  const tail = halves.length === 2 ? parseSide(halves[1] ?? '', true) : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const zeros = 8 - head.length - tail.length;
  return zeros >= 1 ? [...head, ...Array<number>(zeros).fill(0), ...tail] : null;
}

/**
 * The visitor identity the per-IP limits are keyed on, from the gateway header, or null (missing or not a single IP
 * literal: never a shared "empty" bucket). It is canonical, so every spelling of one address hashes the same:
 *  - IPv4: dotted quad (leading-zero or out-of-range octets are junk).
 *  - IPv4-mapped IPv6 (`::ffff:a.b.c.d`): the IPv4.
 *  - other IPv6: only the first 64 bits, e.g. `2001:db8:1:2::/64`. A visitor controls the low 64 bits of their address, so
 *    keying on the full address would hand them a fresh limit per request.
 */
export function clientIp(req: Request): string | null {
  const value = req.headers.get(CLIENT_IP_HEADER)?.trim();
  if (!value) return null;
  const v4 = parseIPv4(value);
  if (v4) return v4.join('.');
  const groups = parseIPv6(value);
  if (!groups) return null;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6]! >> 8, groups[6]! & 255, groups[7]! >> 8, groups[7]! & 255].join('.');
  }
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(':')}::/64`;
}

export type OriginEnv = { ALLOWED_ORIGINS: string[]; PREVIEW_ORIGIN_PATTERN: RegExp };

/**
 * Exact match against ALLOWED_ORIGINS, or the whole origin matching PREVIEW_ORIGIN_PATTERN
 * (`^https://<project>-[a-z0-9-]+-<team>\.vercel\.app$`). The pattern must match the entire string even if it was written
 * without anchors, and `g`/`y` flags are dropped so `lastIndex` state can never make the answer depend on earlier requests.
 * A missing Origin (curl, server-to-server) is not allowed: this endpoint serves the website only.
 */
export function isAllowedOrigin(origin: string | null, env: OriginEnv): boolean {
  if (!origin) return false;
  if (env.ALLOWED_ORIGINS.includes(origin)) return true;
  const pattern = new RegExp(env.PREVIEW_ORIGIN_PATTERN.source, env.PREVIEW_ORIGIN_PATTERN.flags.replace(/[gy]/g, ''));
  const match = pattern.exec(origin);
  return match !== null && match[0] === origin;
}

/** sha256 hex of `${salt}:${ip}` via WebCrypto. The database only ever sees this hash (D18). */
export async function hashIp(ip: string, salt: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}:${ip}`));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

// Whitespace as `\s` sees it plus the zero-width and invisible code points `trim()` leaves alone (including the
// direction marks, the combining grapheme joiner, the Hangul filler and the braille blank).
// eslint-disable-next-line no-misleading-character-class -- U+034F is a combining mark listed on purpose (invisible filler)
const BLANK = /^[\s\u00AD\u034F\u180E\u200B-\u200F\u2060\u2800\u3164\uFEFF]*$/;

/** True when the message has no visible content (empty, whitespace, zero-width characters only). */
export function isBlank(message: string): boolean {
  return BLANK.test(message);
}

// NUL and C0 controls other than \n and \t, and DEL (Postgres text/jsonb reject U+0000; the rest is never legitimate chat text).
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROLS = /[\u0000-\u0008\u000B-\u001F\u007F]/g;
// A lone high surrogate, or a low surrogate not preceded by a high one (Postgres jsonb rejects them, JSON.stringify escapes them).
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * Makes the visitor's text safe to store: strips NUL and C0 controls (except newline and tab) and DEL, replaces unpaired
 * surrogates with U+FFFD. It runs BEFORE the blank and length checks, so the count and the stored text are the sanitised
 * text. U+2028/2029 and everything else are kept. (The web composer should count code points of the trimmed string.)
 */
export function sanitizeMessage(message: string): string {
  return message.replace(CONTROLS, '').replace(LONE_SURROGATE, '\uFFFD');
}

export type BodyResult = { ok: true; text: string } | { ok: false; reason: 'too_large' | 'bad_body' };

/** Reads the body as UTF-8 text, giving up (and cancelling the stream) once it passes `maxBytes`. */
export async function readCappedBody(req: Request, maxBytes: number): Promise<BodyResult> {
  const declared = req.headers.get('content-length');
  if (declared !== null && Number(declared) > maxBytes) return { ok: false, reason: 'too_large' };
  if (!req.body) return { ok: false, reason: 'bad_body' };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    let step: Awaited<ReturnType<typeof reader.read>>;
    try {
      step = await reader.read();
    } catch {
      return { ok: false, reason: 'bad_body' };
    }
    if (step.done) break;
    total += step.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return { ok: false, reason: 'too_large' };
    }
    chunks.push(step.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, reason: 'bad_body' };
  }
}

// Only what crypto.randomUUID() produces: lowercase RFC-4122 v4. The database treats a session id as a bearer token
// (admit_message), so nothing guessable or aliasable (uppercase is the same uuid to Postgres) is accepted.
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type ParsedRequest =
  | { ok: true; sessionId: string; message: string }
  | { ok: false; status: 400 | 413 | 415; reason: 'bad_content_type' | 'too_large' | 'bad_body' | 'bad_json' | 'bad_shape' | 'bad_session' };

/**
 * `POST` JSON `{ sessionId, message }`. Unknown keys are ignored (the shape is ours, not a public API); the types of
 * the known ones are required. A JSON content type is required, which also forces a CORS preflight from browsers.
 */
export async function parseChatRequest(req: Request): Promise<ParsedRequest> {
  const mediaType = (req.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (mediaType !== 'application/json') return { ok: false, status: 415, reason: 'bad_content_type' };
  const body = await readCappedBody(req, MAX_BODY_BYTES);
  if (!body.ok) return { ok: false, status: body.reason === 'too_large' ? 413 : 400, reason: body.reason };
  let json: unknown;
  try {
    json = JSON.parse(body.text);
  } catch {
    return { ok: false, status: 400, reason: 'bad_json' };
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return { ok: false, status: 400, reason: 'bad_shape' };
  const { sessionId, message } = json as { sessionId?: unknown; message?: unknown };
  if (typeof message !== 'string') return { ok: false, status: 400, reason: 'bad_shape' };
  if (typeof sessionId !== 'string' || !UUID_V4.test(sessionId)) return { ok: false, status: 400, reason: 'bad_session' };
  return { ok: true, sessionId, message: sanitizeMessage(message) };
}
