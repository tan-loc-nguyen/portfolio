import { LIMITS } from '@portfolio/shared';
import { describe, expect, it } from 'vitest';
import { MAILTO_SUBJECT, buildMailto, cleanQuestion } from './mailto';

describe('cleanQuestion', () => {
  it('strips control characters (newlines and tabs become spaces) and collapses runs', () => {
    expect(cleanQuestion('a\nb\tc\r\nd\u0000e\u007f f\u0085g')).toBe('a b c d e f g');
  });
  it('strips bidi override characters', () => {
    expect(cleanQuestion('a‮b⁦c')).toBe('abc');
  });
  it('trims', () => {
    expect(cleanQuestion('  hi  ')).toBe('hi');
  });
  it('caps at the message limit in code points (not UTF-16 units), like the server', () => {
    const q = '😀'.repeat(LIMITS.maxMessageChars + 100);
    expect([...cleanQuestion(q)].length).toBeLessThanOrEqual(LIMITS.maxMessageChars);
    expect(cleanQuestion('x'.repeat(LIMITS.maxMessageChars + 100))).toHaveLength(LIMITS.maxMessageChars);
  });
  it('replaces a lone surrogate instead of letting encodeURIComponent throw', () => {
    const lone = `a${String.fromCharCode(0xd83d)}b`;
    expect(() => encodeURIComponent(cleanQuestion(lone))).not.toThrow();
  });
  it('keeps emoji sequences and accents intact', () => {
    expect(cleanQuestion('Xin chào 👨‍👩‍👧')).toBe('Xin chào 👨‍👩‍👧');
  });
});

describe('buildMailto', () => {
  it('has the subject and the URL-encoded question', () => {
    const url = buildMailto('hello@example.com', 'Does Alex know Rust & Go? 100%');
    expect(url.startsWith('mailto:hello@example.com?')).toBe(true);
    expect(url).toContain(`subject=${encodeURIComponent(MAILTO_SUBJECT)}`);
    expect(url).toContain('subject=Question%20from%20your%20portfolio');
    expect(url).toContain(`body=${encodeURIComponent('Does Alex know Rust & Go? 100%')}`);
    // the raw question never leaks unencoded: no raw & or space after "body="
    const body = url.slice(url.indexOf('body=') + 5);
    expect(body).not.toMatch(/[ &?#]/);
  });
  it('encodes markup and newlines in the question; the result is only URL-safe characters', () => {
    const url = buildMailto('a@b.example', '<img src=x onerror=alert(1)>\nline2');
    expect(url).not.toContain('<');
    expect(url).not.toContain('\n');
    expect(decodeURIComponent(url.slice(url.indexOf('body=') + 5))).toBe('<img src=x onerror=alert(1)> line2');
  });
  it('leaves out the body when there is no question', () => {
    expect(buildMailto('a@b.example', null)).toBe(`mailto:a@b.example?subject=${encodeURIComponent(MAILTO_SUBJECT)}`);
    expect(buildMailto('a@b.example', '  \n ')).not.toContain('body=');
  });
  it('keeps the whole URL under ~1800 characters even for a CJK question at the limit', () => {
    const url = buildMailto('hello@example.com', '漢'.repeat(LIMITS.maxMessageChars));
    expect(url.length).toBeLessThan(1800);
    expect(decodeURIComponent(url.slice(url.indexOf('body=') + 5)).startsWith('漢')).toBe(true);
  });
  it('an address with query characters cannot inject another header', () => {
    const url = buildMailto('a@b.example?bcc=evil@x.example', 'q');
    expect(url).not.toMatch(/[?&]bcc=/i);
    expect(url.split('?')).toHaveLength(2);
  });
});
