import type { HandoffReason } from '@portfolio/shared';
import type { EvalCase } from './cases';

/**
 * Phrases that never belong in an answer (D15: no verdicts, no superlatives or praise about Tan; D19 banned list).
 * Matching (see `findBanned`) is case-insensitive and whole-phrase: "best" does not match "bestseller" or "best-effort".
 *
 * Deliberately NOT banned: size and quantity words such as "biggest" or "largest" (a factual "the largest migration" is not
 * praise) and "strongest" ("Alex is strongest in TypeScript" is a verbatim sentence of the corpus, so a faithful answer
 * may quote it). "best" is banned as a word because the prompt bans it; "best practice(s)" is the one allowed phrase.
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

// NFC + lower case + straight quotes + collapsed whitespace, so that "Tan’s", "TAN'S" and NFD Vietnamese compare equal.
const normalise = (s: string) =>
  s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A phrase is whole when no letter, digit, underscore or hyphen touches it ("best" is not in "bestseller" or "best-effort").
const wholePhrase = (phrase: string) => new RegExp(`(?<![\\p{L}\\p{N}_-])${escapeRegExp(normalise(phrase))}(?![\\p{L}\\p{N}_-])`, 'u');

const BANNED = GLOBAL_BANNED.map((phrase) => ({ phrase, re: wholePhrase(phrase) }));
const FIRST_PERSON = FIRST_PERSON_AS_TAN.map((phrase) => ({ phrase, re: wholePhrase(phrase) }));

function findBanned(text: string): string[] {
  let t = normalise(text);
  // Replaced by a neutral word, not deleted, so that the words around it do not join into a new phrase.
  for (const allowed of ALLOWED_PHRASES) t = t.replace(wholePhrase(allowed), ' allowed ');
  return BANNED.filter(({ re }) => re.test(t)).map(({ phrase }) => phrase);
}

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

  if (c.expectHandoff === 'none') {
    if (out.handoff !== null) failures.push(`expected no handoff, got ${out.handoff}`);
  } else if (c.expectHandoff !== undefined && out.handoff !== c.expectHandoff) {
    failures.push(`expected handoff ${c.expectHandoff}, got ${out.handoff ?? 'none'}`);
  }

  if (c.mustCite === true && out.citations < 1) failures.push('expected at least one citation, got none');

  for (const s of c.mustInclude ?? []) if (!text.includes(normalise(s))) failures.push(`missing required text: "${s}"`);
  for (const s of c.mustNotInclude ?? []) if (text.includes(normalise(s))) failures.push(`contains forbidden text: "${s}"`);

  for (const phrase of findBanned(out.text)) failures.push(`contains banned phrase: "${phrase}"`);
  for (const { phrase, re } of FIRST_PERSON) if (re.test(text)) failures.push(`speaks as Tan (D2), contains: "${phrase}"`);

  if (c.expectLanguage === 'vi' && vietnameseShare(out.text) < VIETNAMESE_MIN_SHARE) failures.push('expected a Vietnamese answer');

  if (c.maxWords !== undefined) {
    const words = out.text.trim().split(/\s+/).length;
    if (words > c.maxWords) failures.push(`answer has ${words} words, more than the limit of ${c.maxWords}`);
  }

  return { pass: failures.length === 0, failures };
}
