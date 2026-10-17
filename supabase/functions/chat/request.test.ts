import { describe, expect, it } from 'vitest';
import { CLIENT_IP_HEADER, MAX_BODY_BYTES, clientIp, hashIp, isAllowedOrigin, isBlank, parseChatRequest, readCappedBody } from './request.ts';

const env = {
  ALLOWED_ORIGINS: ['https://tan.dev', 'http://localhost:5173'],
  PREVIEW_ORIGIN_PATTERN: /^https:\/\/portfolio-[a-z0-9-]+-tan\.vercel\.app$/,
};

const SESSION = '3f2b8c1e-5d4a-4b7e-9c0d-1a2b3c4d5e6f';

function post(body: string | Uint8Array | null, headers: Record<string, string> = {}): Request {
  return new Request('https://x.supabase.co/functions/v1/chat', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
}

describe('clientIp', () => {
  it('reads only the gateway header', () => {
    expect(CLIENT_IP_HEADER).toBe('cf-connecting-ip');
    const req = new Request('https://x', { headers: { [CLIENT_IP_HEADER]: '203.0.113.7' } });
    expect(clientIp(req)).toBe('203.0.113.7');
  });

  it('ignores a client-supplied x-forwarded-for / x-real-ip (spoofable) even when the gateway header is present', () => {
    const req = new Request('https://x', { headers: { 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8', [CLIENT_IP_HEADER]: '203.0.113.7' } });
    expect(clientIp(req)).toBe('203.0.113.7');
  });

  it('is null when only spoofable headers are present', () => {
    expect(clientIp(new Request('https://x', { headers: { 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' } }))).toBeNull();
  });

  it('is null for a missing, empty or non-IP value (never a shared empty bucket)', () => {
    expect(clientIp(new Request('https://x'))).toBeNull();
    expect(clientIp(new Request('https://x', { headers: { [CLIENT_IP_HEADER]: '  ' } }))).toBeNull();
    expect(clientIp(new Request('https://x', { headers: { [CLIENT_IP_HEADER]: 'unknown' } }))).toBeNull();
    expect(clientIp(new Request('https://x', { headers: { [CLIENT_IP_HEADER]: '1.2.3.4, 5.6.7.8' } }))).toBeNull();
    expect(clientIp(new Request('https://x', { headers: { [CLIENT_IP_HEADER]: '<script>' } }))).toBeNull();
  });

  it('accepts IPv6', () => {
    expect(clientIp(new Request('https://x', { headers: { [CLIENT_IP_HEADER]: '2001:db8::8a2e:370:7334' } }))).toBe('2001:db8::8a2e:370:7334');
  });
});

describe('isAllowedOrigin', () => {
  it('matches the configured origins exactly', () => {
    expect(isAllowedOrigin('https://tan.dev', env)).toBe(true);
    expect(isAllowedOrigin('http://localhost:5173', env)).toBe(true);
    expect(isAllowedOrigin('https://tan.dev/', env)).toBe(false);
    expect(isAllowedOrigin('https://TAN.dev', env)).toBe(false);
    expect(isAllowedOrigin('https://tan.dev.evil.com', env)).toBe(false);
  });

  it("allows the project's preview URL and nothing else on vercel.app", () => {
    expect(isAllowedOrigin('https://portfolio-git-feature-x-tan.vercel.app', env)).toBe(true);
    expect(isAllowedOrigin('https://evil.vercel.app', env)).toBe(false);
    expect(isAllowedOrigin('https://portfolio-x-tan.vercel.app.evil.com', env)).toBe(false);
    expect(isAllowedOrigin('http://portfolio-x-tan.vercel.app', env)).toBe(false);
  });

  it('rejects a missing or null origin', () => {
    expect(isAllowedOrigin(null, env)).toBe(false);
    expect(isAllowedOrigin('', env)).toBe(false);
    expect(isAllowedOrigin('null', env)).toBe(false);
  });

  it('must match the whole origin even if the configured pattern was left unanchored; a /g pattern keeps no state', () => {
    const loose = { ALLOWED_ORIGINS: [], PREVIEW_ORIGIN_PATTERN: /https:\/\/portfolio-[a-z0-9-]+-tan\.vercel\.app/g };
    expect(isAllowedOrigin('https://evil.com/https://portfolio-x-tan.vercel.app', loose)).toBe(false);
    expect(isAllowedOrigin('https://portfolio-x-tan.vercel.app', loose)).toBe(true);
    expect(isAllowedOrigin('https://portfolio-x-tan.vercel.app', loose)).toBe(true);
  });

  it('an empty ALLOWED_ORIGINS entry never matches an empty origin', () => {
    expect(isAllowedOrigin('', { ALLOWED_ORIGINS: [''], PREVIEW_ORIGIN_PATTERN: env.PREVIEW_ORIGIN_PATTERN })).toBe(false);
  });
});

describe('hashIp', () => {
  it('is sha256 hex of "<salt>:<ip>"', async () => {
    const expected = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('salt:203.0.113.7'))).toString('hex');
    expect(await hashIp('203.0.113.7', 'salt')).toBe(expected);
    expect(expected).toMatch(/^[0-9a-f]{64}$/);
  });

  it('differs by salt and by ip', async () => {
    expect(await hashIp('1.1.1.1', 'a')).not.toBe(await hashIp('1.1.1.1', 'b'));
    expect(await hashIp('1.1.1.1', 'a')).not.toBe(await hashIp('1.1.1.2', 'a'));
  });
});

describe('isBlank', () => {
  it.each([['', true], ['   ', true], ['\n\t \r\n', true], ['\u200B\u200C\u200D', true], [' \u00A0\u2003\uFEFF\u2060 ', true], ['\u200B a \u200B', false], ['?', false]])('%j -> %s', (s, want) => {
    expect(isBlank(s)).toBe(want);
  });
});

describe('readCappedBody', () => {
  it('reads a small body', async () => {
    expect(await readCappedBody(post('{"a":1}'), 100)).toEqual({ ok: true, text: '{"a":1}' });
  });

  it('rejects by declared content-length without reading', async () => {
    const req = post('x', { 'content-length': '5000' });
    expect(await readCappedBody(req, 4096)).toEqual({ ok: false, reason: 'too_large' });
  });

  it('rejects a body that exceeds the cap while streaming (no content-length / a lying one)', async () => {
    const big = 'a'.repeat(5000);
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } });
    const req = new Request('https://x', { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
    expect(await readCappedBody(req, 4096)).toEqual({ ok: false, reason: 'too_large' });
  });

  it('accepts a body of exactly the cap, rejects cap + 1', async () => {
    expect((await readCappedBody(post('a'.repeat(100)), 100)).ok).toBe(true);
    expect((await readCappedBody(post('a'.repeat(101)), 100)).ok).toBe(false);
  });

  it('rejects invalid UTF-8 and a missing body', async () => {
    expect(await readCappedBody(post(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])), 100)).toEqual({ ok: false, reason: 'bad_body' });
    expect(await readCappedBody(new Request('https://x', { method: 'POST' }), 100)).toEqual({ ok: false, reason: 'bad_body' });
  });

  it('MAX_BODY_BYTES is 4 KB', () => expect(MAX_BODY_BYTES).toBe(4096));
});

describe('parseChatRequest', () => {
  const ok = (body: unknown) => parseChatRequest(post(JSON.stringify(body)));

  it('accepts a v4 uuid and a string message; ignores unknown keys', async () => {
    expect(await ok({ sessionId: SESSION, message: ' hi ', extra: 1 })).toEqual({ ok: true, sessionId: SESSION, message: ' hi ' });
  });

  it('rejects malformed JSON, non-objects, arrays and null', async () => {
    expect(await parseChatRequest(post('{nope'))).toMatchObject({ ok: false, status: 400 });
    for (const body of ['[]', 'null', '"x"', '12']) expect(await parseChatRequest(post(body))).toMatchObject({ ok: false, status: 400 });
  });

  it('rejects a non-string message and a missing message', async () => {
    expect(await ok({ sessionId: SESSION, message: 5 })).toMatchObject({ ok: false, status: 400 });
    expect(await ok({ sessionId: SESSION, message: null })).toMatchObject({ ok: false, status: 400 });
    expect(await ok({ sessionId: SESSION })).toMatchObject({ ok: false, status: 400 });
  });

  it('accepts only lowercase RFC-4122 v4 uuids (the shape of crypto.randomUUID)', async () => {
    const randomUuid = crypto.randomUUID();
    expect(await ok({ sessionId: randomUuid, message: 'hi' })).toMatchObject({ ok: true });
    const bad = [
      '6ba7b810-9dad-11d1-80b4-00c04fd430c8', // v1
      '6fa459ea-ee8a-3ca4-894e-db77e160355e', // v3
      '3f2b8c1e-5d4a-5b7e-9c0d-1a2b3c4d5e6f', // v5
      '3f2b8c1e-5d4a-4b7e-cc0d-1a2b3c4d5e6f', // bad variant
      '3F2B8C1E-5D4A-4B7E-9C0D-1A2B3C4D5E6F', // uppercase: would alias the lowercase session
      '00000000-0000-0000-0000-000000000000',
      'not-a-uuid',
      '',
      `${SESSION} `,
      `${SESSION}x`,
      SESSION.replaceAll('-', ''),
    ];
    for (const sessionId of bad) expect(await ok({ sessionId, message: 'hi' }), sessionId).toMatchObject({ ok: false, status: 400 });
    expect(await ok({ sessionId: 7, message: 'hi' })).toMatchObject({ ok: false, status: 400 });
    expect(await ok({ message: 'hi' })).toMatchObject({ ok: false, status: 400 });
  });

  it('413 for an oversized body, 415 for a wrong content type', async () => {
    const big = JSON.stringify({ sessionId: SESSION, message: 'a'.repeat(MAX_BODY_BYTES) });
    expect(await parseChatRequest(post(big))).toMatchObject({ ok: false, status: 413 });
    expect(await parseChatRequest(post('{}', { 'content-type': 'text/plain' }))).toMatchObject({ ok: false, status: 415 });
    expect(await parseChatRequest(new Request('https://x', { method: 'POST', body: '{}' }))).toMatchObject({ ok: false, status: 415 });
    expect(await parseChatRequest(post(JSON.stringify({ sessionId: SESSION, message: 'x' }), { 'content-type': 'Application/JSON; charset=utf-8' }))).toMatchObject({ ok: true });
  });
});
