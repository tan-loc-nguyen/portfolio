// Request helpers: client IP and hash, origin check, body parsing. Runtime-neutral: web APIs only.
import { LIMITS } from '@portfolio/shared/chat';

/** The ONE client-IP header (D18, D32); NEEDS DEPLOYED VERIFICATION with forged headers, missing = 400 (fail closed). */
export const CLIENT_IP_HEADER = 'cf-connecting-ip';

/** Body is `{ sessionId, message }`: worst case 4 UTF-8 bytes per code point of the longest message, plus the JSON envelope. */
export const MAX_BODY_BYTES = LIMITS.maxMessageChars * 4 + 1024;

const IPV4 = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/;

function parseIPv4(text: string): number[] | null {
  if (!IPV4.test(text)) return null;
  const octets = text.split('.').map(Number);
  return octets.every((o) => o <= 255) ? octets : null;
}

/** Eight 16-bit groups of an IPv6 literal (`::` expanded, IPv4 tail converted), or null. */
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

/** Canonical IP for per-IP limits, or null: IPv4, mapped IPv6 as IPv4, other IPv6 as its /64 (visitors control the low 64). */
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

/** Exact ALLOWED_ORIGINS match or whole-origin PREVIEW_ORIGIN_PATTERN match (`g`/`y` dropped); missing Origin is refused. */
export function isAllowedOrigin(origin: string | null, env: OriginEnv): boolean {
  if (!origin) return false;
  if (env.ALLOWED_ORIGINS.includes(origin)) return true;
  const pattern = new RegExp(env.PREVIEW_ORIGIN_PATTERN.source, env.PREVIEW_ORIGIN_PATTERN.flags.replace(/[gy]/g, ''));
  const match = pattern.exec(origin);
  return match !== null && match[0] === origin;
}

/** sha256 hex of `${salt}:${ip}`; the database only sees this hash (D18). */
export async function hashIp(ip: string, salt: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}:${ip}`));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

// `\s` plus zero-width/invisible code points `trim()` leaves alone
// eslint-disable-next-line no-misleading-character-class -- U+034F is a combining mark listed on purpose (invisible filler)
const BLANK = /^[\s\u00AD\u034F\u180E\u200B-\u200F\u2060\u2800\u3164\uFEFF]*$/;

/** No visible content (empty, whitespace, zero-width only). */
export function isBlank(message: string): boolean {
  return BLANK.test(message);
}

// NUL, C0 controls except \n and \t, DEL (Postgres text/jsonb reject U+0000)
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROLS = /[\u0000-\u0008\u000B-\u001F\u007F]/g;
// lone surrogates (Postgres jsonb rejects them)
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Strips NUL/C0 controls (not newline, tab) and DEL, lone surrogates to U+FFFD; runs before blank/length checks. */
export function sanitizeMessage(message: string): string {
  return message.replace(CONTROLS, '').replace(LONE_SURROGATE, '\uFFFD');
}

export type BodyResult = { ok: true; text: string } | { ok: false; reason: 'too_large' | 'bad_body' };

/** UTF-8 text, cancelling the stream past `maxBytes`. */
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

// crypto.randomUUID() output only (lowercase v4): the session id is a bearer token, nothing aliasable
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type ParsedRequest =
  | { ok: true; sessionId: string; message: string }
  | { ok: false; status: 400 | 413 | 415; reason: 'bad_content_type' | 'too_large' | 'bad_body' | 'bad_json' | 'bad_shape' | 'bad_session' };

/** `POST` JSON `{ sessionId, message }`; a JSON content type forces a CORS preflight. */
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
