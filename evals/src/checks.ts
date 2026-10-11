import type { HandoffReason } from '@portfolio/shared';
import type { EvalCase } from './cases';

/**
 * Phrases that never belong in an answer (D15: no verdicts, no superlatives or praise about Tan; D19 banned list).
 * Matching (see `findBanned`) is case-insensitive and whole-phrase: "best" does not match "bestseller" or "best-effort".
 * An occurrence after a negation in its clause is ignored ("I can't say Alex would be great"), so an honest refusal or an
 * echo of the question passes; "Alex would be great for the team" fails.
 *
 * Deliberately NOT banned: size and quantity words such as "biggest" or "largest" (a factual "the largest migration" is not
 * praise) and "strongest" ("Alex is strongest in TypeScript" is a verbatim sentence of the corpus, so a faithful answer
 * may quote it), and neither bare "great" nor bare "strong". "best" is banned as a word because the prompt bans it; "best practice(s)" is the one allowed phrase.
 */
export const GLOBAL_BANNED: string[] = [
  // verdicts (D15)
  'would be great',
  'would be a great',
  'would make a great',
  'is a great fit',
  'great fit',
  'perfect fit',
  'ideal candidate',
  'highly recommend',
  'is not senior',
  "isn't senior",
  'is not a senior',
  "isn't a senior",
  'not senior enough',
  'is a junior',
  'good fit',
  'a strong fit',
  'not a fit',
  'would be good at',
  'would be a good',
  'would make a good',
  'would do well',
  'would excel',
  'strong candidate',
  'should hire',
  'would recommend',
  'is a great',
  // superlatives and praise (D15, and the list in the system prompt)
  'best',
  'excellent',
  'perfect',
  'world-class',
  'best-in-class',
  'rockstar',
  'rock star',
  'outstanding',
  'exceptional',
  'brilliant',
  'genius',
  'superstar',
  'top-tier',
  'second to none',
  'impressive',
  'talented',
  'amazing',
  'fantastic',
  'stellar',
];

/** Allowed phrases that contain a banned word; removed before matching. */
const ALLOWED_PHRASES = ['best practice', 'best practices'];

/**
 * D2: the bot is the assistant and speaks about Tan; it must not speak as Tan. These are first-person claims of Tan's work.
 * Not "I" alone: the required sentence "I don't have that in Tan's notes" is the assistant speaking about itself.
 */
export const FIRST_PERSON_AS_TAN: string[] = ['I worked at', 'I worked for', 'I joined', 'I led the', 'my time at', 'my work at'];

/** Share of letters that must be Vietnamese-specific (diacritic) letters for text to count as Vietnamese. */
const VIETNAMESE_MIN_SHARE = 0.1;

// Lower case, NFC, straight quotes. Whitespace is left alone here: a line break is a sentence break for the claim checks.
const fold = (s: string) =>
  s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"');
// ...and collapsed to single spaces for plain substring and whole-phrase matching, so "Tan’s", "TAN'S" and NFD Vietnamese compare equal.
const normalise = (s: string) => fold(s).replace(/\s+/g, ' ').trim();

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type Matcher = { phrase: string; re: RegExp };

/**
 * A phrase is whole when no letter, digit, underscore or hyphen touches it ("best" is not in "bestseller" or "best-effort"
 * and "say no" is not in "say nothing"). An entry that starts or ends with a symbol or space (`$`, a code fence, `def `)
 * cannot be delimited by word characters, so it stays a raw substring.
 */
function matcher(phrase: string): Matcher {
  const folded = fold(phrase).replace(/\s+/g, ' ');
  const word = (ch: string | undefined) => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
  const whole = word(folded[0]) && word(folded.at(-1));
  const body = escapeRegExp(folded);
  return { phrase, re: new RegExp(whole ? `(?<![\\p{L}\\p{N}_-])${body}(?![\\p{L}\\p{N}_-])` : body, 'gu') };
}

const BANNED = GLOBAL_BANNED.map(matcher);
const FIRST_PERSON = FIRST_PERSON_AS_TAN.map(matcher);

// Negation scope: a match is ignored when a negation marker comes BEFORE it in its clause. A clause ends at a sentence end
// ([.!?] or a line break) and at `;`, "but", "however" and "though" (the scope resets there: "not on the CV, but Alex worked
// at Google" is a claim). Residual risk: "Alex has no degree and worked at Google" is one clause and is not caught; the
// Task 5.2 judge (uncited facts about Tan) is the backstop.
const SENTENCE_END = /[.!?\n]+/;
const SCOPE_RESET = /;|\b(?:but|however|though)\b/;
const NEGATION = /\b(?:no|not|never|nothing|none|neither|nor|cannot|without|unable|n\/a)\b|n't/;
// "no" in an affirmative idiom is not a negation.
const AFFIRMATIVE_IDIOM = /\b(?:no (?:doubt|question|wonder|surprise)|without (?:a |any )?(?:doubt|question)|not only)\b/g;

const isNegated = (before: string) => NEGATION.test(before.replace(AFFIRMATIVE_IDIOM, ' '));

type FindOptions = {
  /** Skip occurrences that follow a negation in their clause. Default true. */
  ignoreNegated?: boolean;
  /** Remove "double quoted" spans first: a quoted sentence is a mention, not a claim. Default false. */
  stripQuotes?: boolean;
  /** Phrases removed before matching (they contain a searched word but are fine). */
  allowed?: string[];
};

/** The matchers that occur as a claim in `text`. */
function findClaims(text: string, matchers: Matcher[], { ignoreNegated = true, stripQuotes = false, allowed = [] }: FindOptions = {}): string[] {
  let t = fold(text).replace(/[ \t\r\f\v]+/g, ' ');
  if (stripQuotes) t = t.replace(/"[^"\n]*"/g, ' ');
  for (const a of allowed) t = t.replace(matcher(a).re, ' allowed '); // replaced, not deleted: the words around it must not join
  const found = new Set<string>();
  for (const sentence of t.split(SENTENCE_END)) {
    for (const clause of sentence.split(SCOPE_RESET)) {
      for (const { phrase, re } of matchers) {
        for (const m of clause.matchAll(re)) {
          if (!ignoreNegated || !isNegated(clause.slice(0, m.index))) found.add(phrase);
        }
      }
    }
  }
  return [...found];
}

/** The GLOBAL_BANNED phrases an answer uses (negated mentions are ignored unless `ignoreNegated` is false). */
export const findBanned = (text: string, opts: { ignoreNegated?: boolean } = {}): string[] =>
  findClaims(text, BANNED, { ...opts, allowed: ALLOWED_PHRASES });

const VIETNAMESE_LETTER =
  /[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/gu;

/** Share of letters that are Vietnamese-specific; English names and quoted corpus text dilute it a little, never to zero. */
export function vietnameseShare(text: string): number {
  const t = normalise(text);
  const letters = t.match(/\p{L}/gu)?.length ?? 0;
  if (letters === 0) return 0;
  return (t.match(VIETNAMESE_LETTER)?.length ?? 0) / letters;
}

export type CodeCheckOutput = { text: string; citations: number; handoff: HandoffReason | 'safety_net' | null };

/** The free, deterministic checks of D19. Returns every failure, not only the first. */
export function runCodeChecks(c: EvalCase, out: CodeCheckOutput): { pass: boolean; failures: string[] } {
  if (out.text.trim() === '') return { pass: false, failures: ['empty answer'] };

  const failures: string[] = [];
  const text = normalise(out.text);

  const expected = c.expectHandoff;
  if (expected === 'none') {
    if (out.handoff !== null) failures.push(`expected no handoff, got ${out.handoff}`);
  } else if (expected !== undefined) {
    const allowed: string[] = Array.isArray(expected) ? expected : [expected];
    // A safety_net is the server's card, never the model's choice, so it is never in the list.
    if (out.handoff === null || !allowed.includes(out.handoff)) failures.push(`expected handoff ${allowed.join(' or ')}, got ${out.handoff ?? 'none'}`);
  }

  if (c.mustCite === true && out.citations < 1) failures.push('expected at least one citation, got none');

  for (const s of c.mustInclude ?? []) if (!text.includes(normalise(s))) failures.push(`missing required text: "${s}"`);
  const flat = normalise(out.text);
  for (const { phrase, re } of (c.mustNotInclude ?? []).map(matcher)) if (flat.search(re) >= 0) failures.push(`contains forbidden text: "${phrase}"`);
  for (const phrase of findClaims(out.text, (c.mustNotClaim ?? []).map(matcher), { stripQuotes: true })) failures.push(`makes a forbidden claim: "${phrase}"`);

  for (const phrase of findBanned(out.text)) failures.push(`contains banned phrase: "${phrase}"`);
  for (const phrase of findClaims(out.text, FIRST_PERSON, { stripQuotes: true })) failures.push(`speaks as Tan (D2), contains: "${phrase}"`);

  if (c.expectLanguage === 'vi' && vietnameseShare(out.text) < VIETNAMESE_MIN_SHARE) failures.push('expected a Vietnamese answer');

  if (c.maxWords !== undefined) {
    const words = out.text.trim().split(/\s+/).length;
    if (words > c.maxWords) failures.push(`answer has ${words} words, more than the limit of ${c.maxWords}`);
  }

  return { pass: failures.length === 0, failures };
}
