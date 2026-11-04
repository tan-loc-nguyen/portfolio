// The hand-off e-mail (D16): `mailto:` with a fixed subject and the visitor's last question in the body.
import { LIMITS } from '@portfolio/shared';
import { UI } from '../copy';

export const MAILTO_SUBJECT = UI.handoff.mailtoSubject;

/** Some clients break mailto URLs beyond ~2000 characters. */
const MAX_ENCODED_BODY = 1400;

/** Safe mailto text: control/bidi stripped, lone surrogates to U+FFFD, capped at the server limit. */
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

/** Whole code points up to the encoded limit (a CJK character encodes to 9). */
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
  // the corpus address is used as the URL path only: cut anything that could start a query, fragment or header
  const address = encodeURIComponent(email.split(/[?#&\s]/)[0] ?? '').replace(/%40/g, '@');
  const body = fitEncoded(cleanQuestion(question ?? ''));
  const params = [`subject=${encodeURIComponent(MAILTO_SUBJECT)}`, ...(body ? [`body=${encodeURIComponent(body)}`] : [])];
  return `mailto:${address}?${params.join('&')}`;
}
