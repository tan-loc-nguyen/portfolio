// Best-effort PII redaction for text we store (unanswered-question log D17, conversation history D30).
// Runtime-neutral (Node and Deno): no node: imports.
//
// Both passes are single left-to-right scans (no regex with nested/unbounded quantifiers), so cost is
// linear in the input and there is no catastrophic backtracking, even on ~100KB adversarial text.
// Known limits: obfuscated forms ("a [at] b dot com", zero-width characters inside digits, spelled-out
// numbers) are not caught; this keeps the no-personal-data promise for ordinary input, it is not a guarantee.

const EMAIL = '[email]';
const PHONE = '[phone]';

const RE_LETTER = /^[\p{L}\p{M}]$/u;
const RE_DIGIT = /^\p{Nd}$/u; // includes fullwidth and other-script digits
const RE_LOCAL = /^[\p{L}\p{M}\p{Nd}._%+-]$/u;
const RE_DOMAIN = /^[\p{L}\p{M}\p{Nd}.-]$/u;

const isDigit = (c: string | undefined): c is string => c !== undefined && RE_DIGIT.test(c);
const isLetter = (c: string | undefined): boolean => c !== undefined && RE_LETTER.test(c);
const isWord = (c: string | undefined): boolean => c === '_' || isLetter(c) || isDigit(c);
const isAt = (c: string | undefined): boolean => c === '@' || c === '＠';

// Digits normalised to ASCII values for year/date checks (fullwidth digits etc.).
const num = (digits: string): number => {
  let n = 0;
  for (const ch of digits) n = n * 10 + (ch.codePointAt(0)! >= 48 && ch.codePointAt(0)! <= 57 ? ch.codePointAt(0)! - 48 : 0);
  return n;
};

// ---- emails -------------------------------------------------------------------------------------

// Returns the exclusive end index of a valid domain starting at `start`, or -1.
function domainEnd(a: string[], start: number): number {
  let j = start;
  while (j < a.length && RE_DOMAIN.test(a[j]!)) j++;
  while (j > start && (a[j - 1] === '.' || a[j - 1] === '-')) j--; // trailing sentence punctuation is not part of it
  const labels = a.slice(start, j).join('').split('.');
  if (labels.length < 2 || labels.some((l) => l === '' || l.startsWith('-') || l.endsWith('-'))) return -1;
  const tld = labels[labels.length - 1]!;
  return [...tld].length >= 2 && [...tld].every((c) => isLetter(c)) ? j : -1;
}

function redactEmails(a: string[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < a.length) {
    const c = a[i]!;
    if (isAt(c)) {
      let k = 0; // length of the local part already in `out`
      while (k < out.length && RE_LOCAL.test(out[out.length - 1 - k]!)) k++;
      const end = k > 0 ? domainEnd(a, i + 1) : -1;
      if (end !== -1) {
        out.length -= k;
        out.push(EMAIL);
        i = end;
        continue;
      }
    }
    out.push(c);
    i++;
  }
  return out;
}

// ---- phone numbers ------------------------------------------------------------------------------

const isSep = (c: string | undefined): boolean => c === ' ' || c === ' ' || c === '-' || c === '.';

type Candidate = { end: number; groups: string[]; seps: string[]; marked: boolean };

// Parses digit groups joined by single separators: optional leading '+', optional parentheses.
function scanCandidate(a: string[], start: number): Candidate | null {
  let i = start;
  let marked = false; // '+' prefix or parentheses seen: unmistakably phone-shaped
  let open = false;
  const groups: string[] = [];
  const seps: string[] = [];
  if (a[i] === '+') {
    marked = true;
    i++;
  }
  if (a[i] === '(' && isDigit(a[i + 1])) {
    marked = open = true;
    i++;
  }
  let end = i;
  for (;;) {
    let run = '';
    while (isDigit(a[i])) run += a[i++];
    if (run === '') break;
    groups.push(run);
    end = i;
    if (open && a[i] === ')') {
      open = false;
      i++;
      end = i;
      if (isDigit(a[i])) {
        seps.push(''); // "(555)123-4567": no separator after the area code
        continue;
      }
    }
    const spacedDash = a[i] === ' ' && a[i + 1] === '-' && a[i + 2] === ' '; // "555 - 123 - 4567"
    if (!spacedDash && !isSep(a[i])) break;
    const sep = spacedDash ? '-' : a[i]!;
    let next = i + (spacedDash ? 3 : 1);
    let opens = false;
    if (a[next] === '(' && !open && isDigit(a[next + 1])) {
      opens = true;
      next++;
    }
    if (!isDigit(a[next])) break;
    seps.push(sep);
    if (opens) marked = open = true;
    i = next;
  }
  return groups.length === 0 ? null : { end, groups, seps, marked };
}

const isYear = (g: string): boolean => g.length === 4 && num(g) >= 1900 && num(g) <= 2100;
const between = (g: string, lo: number, hi: number): boolean => g.length <= 2 && num(g) >= lo && num(g) <= hi;

// Dates, year ranges and version-like strings must survive: "2023-2024", "2023-01-15", "15.01.2023", "1.2.3.4.5.6.7".
function looksLikeDateOrYears({ groups, seps }: Candidate): boolean {
  if (groups.every(isYear)) return true;
  if (Math.max(...groups.map((g) => g.length)) < 2) return true;
  const [x, y, z] = groups;
  if (groups.length === 3 && seps.every((s) => s === seps[0] && (s === '-' || s === '.'))) {
    if (isYear(x!) && between(y!, 1, 12) && between(z!, 1, 31)) return true; // 2023-01-15
    if (between(x!, 1, 31) && between(y!, 1, 31) && isYear(z!)) return true; // 15-01-2023, 01.15.2023
  }
  return false;
}

function redactPhones(a: string[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < a.length) {
    const c = a[i]!;
    const startsCandidate =
      (isDigit(c) || ((c === '+' || c === '(') && (isDigit(a[i + 1]) || a[i + 1] === '('))) && !isWord(a[i - 1]);
    const cand = startsCandidate ? scanCandidate(a, i) : null;
    if (!cand) {
      out.push(c);
      i++;
      continue;
    }
    const digits = cand.groups.reduce((n, g) => n + [...g].length, 0);
    const separated = cand.marked || cand.groups.length > 1;
    // Plain unseparated runs need more digits: 7-8 are usually ids, byte counts, years glued together.
    const longEnough = digits >= (separated ? 7 : 9);
    const glued = a[cand.end] === '_' || isLetter(a[cand.end]); // part of a token like abc1234567890 or 0912345678th
    // Whether or not it is redacted, consume the whole candidate so every character is scanned once.
    if (longEnough && !glued && !looksLikeDateOrYears(cand)) out.push(PHONE);
    else for (let k = i; k < cand.end; k++) out.push(a[k]!);
    i = cand.end;
  }
  return out;
}

export function redactPii(text: string): string {
  if (text === '') return text;
  return redactPhones(redactEmails(Array.from(text))).join('');
}
