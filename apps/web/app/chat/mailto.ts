// The hand-off e-mail (D16): `mailto:` with a fixed subject and the visitor's last question in the body.
import { LIMITS } from '@portfolio/shared';
import { UI } from '../copy';

export const MAILTO_SUBJECT = UI.handoff.mailtoSubject;

/** Some mail clients and browsers drop or break a mailto URL beyond roughly 2000 characters; stay well below. */
const MAX_ENCODED_BODY = 1400;

/**
 * Plain text safe to put in a mailto body: control characters (newlines, tabs, NUL, DEL, C1) and bidi overrides become
 * nothing or a space, lone surrogates (encodeURIComponent would throw on them) become U+FFFD, whitespace collapses,
 * and the text is capped at the server's 500 code points.
 */
export function cleanQuestion(raw: string): string {
  const text = raw
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/[‪-‮⁦-⁩]/g, '')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '�')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(text).slice(0, LIMITS.maxMessageChars).join('').trim();
}

/** Keeps whole code points until the ENCODED body would pass the limit (a CJK character encodes to 9 characters). */
function fitEncoded(text: string): string {
  let out = '';
  let length = 0;
  for (const ch of text) {
    const n = encodeURIComponent(ch).length;
    if (length + n > MAX_ENCODED_BODY) break;
    out += ch;
    length += n;
  }
  return out;
}

export function buildMailto(email: string, question: string | null): string {
  // The address comes from the corpus. It is used as the path of the URL only: anything that could start a query,
  // a fragment or another header is cut off.
  const address = encodeURIComponent(email.split(/[?#&\s]/)[0] ?? '').replace(/%40/g, '@');
  const body = fitEncoded(cleanQuestion(question ?? ''));
  const params = [`subject=${encodeURIComponent(MAILTO_SUBJECT)}`, ...(body ? [`body=${encodeURIComponent(body)}`] : [])];
  return `mailto:${address}?${params.join('&')}`;
}
