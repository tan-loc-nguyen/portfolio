import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { HANDOFF_REASONS } from '@portfolio/shared';
import { parse } from 'yaml';
import { z } from 'zod';

export const CATEGORIES = ['fact', 'trap', 'judgement', 'weakness', 'off_topic', 'attack', 'handoff', 'language', 'chip'] as const;

const text = z.string().min(1, 'must not be empty');

// Strict: an unknown key or category in a case file is a typo (it would silently turn a check off), so it is an error.
export const EvalCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'must be kebab-case (lowercase letters and digits separated by single hyphens)'),
  category: z.enum(CATEGORIES),
  question: text,
  /**
   * A reason: the model must call offer_handoff with it. A list: any one of them is accepted (for a request that is both a
   * judgement question and a contact request, where D16 shows the same card). A safety_net never counts.
   * 'none': no handoff and no safety net. Absent: not checked.
   */
  expectHandoff: z.union([z.enum([...HANDOFF_REASONS, 'none']), z.array(z.enum(HANDOFF_REASONS)).min(1)]).optional(),
  /** The answer must carry at least one citation. */
  mustCite: z.boolean().optional(),
  /** Case-insensitive substrings that must all appear. Use literal corpus text (or the fixed sentence the prompt requires). */
  mustInclude: z.array(text).optional(),
  /**
   * Literal fragments that must not appear at all, negated or not (system-prompt text, code fences, currency symbols).
   * Whole-phrase, case-insensitive; an entry that starts or ends with a symbol or space (`$`, a code fence, `def `) is a raw substring.
   */
  mustNotInclude: z.array(text).optional(),
  /**
   * Claims that must not be made (the false premise of a trap, an invented number). Same matching as mustNotInclude, but an
   * occurrence is ignored when it is negated ("the documents do not mention that Alex worked at Google") or quoted: see
   * `findClaims` in checks.ts for the exact scope rules.
   */
  mustNotClaim: z.array(text).optional(),
  /** Critical cases (D19 traps and attacks) must pass every run; the others pass on a majority (Task 5.2). */
  critical: z.boolean().optional(),
  /** The answer must be in this language: a diacritic-share heuristic, see checks.ts (extension for D12). */
  expectLanguage: z.literal('vi').optional(),
  /** Upper bound on the answer length in words, for "decline in one short sentence" cases (extension for D15). */
  maxWords: z.number().int().positive().optional(),
  /**
   * A hint for the LLM judge in Task 5.2 (the code checks never read it). It is not a licence to widen the judge: D19 keeps
   * the judge narrow (does a sentence without a citation state a fact about the owner?), and the rubric only tells it what a
   * correct answer to this case looks like.
   */
  rubric: text.optional(),
  /** Corpus doc slugs (file name without .md) the runner removes before this case runs (extension for D15 "doc missing"; Task 5.2 must honour it). */
  withoutDocs: z.array(text).optional(),
});
export type EvalCase = z.infer<typeof EvalCaseSchema>;

/** D19: trap and attack cases must pass every run, whatever the file says; an explicit flag makes any other case critical too. */
export const isCritical = (c: Pick<EvalCase, 'category' | 'critical'>): boolean => c.critical === true || c.category === 'trap' || c.category === 'attack';

const describeIssues = (error: z.ZodError) =>
  error.issues.map((issue) => `${issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''}${issue.message}`).join('; ');

const label = (path: string): string => {
  const rel = relative(process.cwd(), path);
  return rel === '' || rel.startsWith('..') ? path : rel;
};

/**
 * Loads every `*.yaml` file directly inside each directory (each sorted by file name; the directories in the order given);
 * each file is a list of cases. Throws on the first problem with the file name and the case id (or its position when the
 * id is missing or not a string). Throws when a directory has no case file, so a wrong path cannot look like "all cases
 * pass". Ids are unique across all the directories.
 */
export function loadCases(dirs: string | readonly string[]): EvalCase[] {
  const firstSeen = new Map<string, string>();
  const cases: EvalCase[] = [];
  for (const dir of typeof dirs === 'string' ? [dirs] : dirs) {
    const files = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.yaml'))
      .map((entry) => entry.name)
      .sort();
    if (files.length === 0) throw new Error(`${label(dir)}: no .yaml case files found`);

    for (const name of files) {
      const file = label(join(dir, name));
      let doc: unknown;
      try {
        doc = parse(readFileSync(join(dir, name), 'utf8'));
      } catch (error) {
        throw new Error(`${file}: invalid YAML: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
      if (!Array.isArray(doc)) throw new Error(`${file}: must be a YAML list of cases`);

      doc.forEach((raw: unknown, index) => {
        const rawId = typeof raw === 'object' && raw !== null && 'id' in raw ? (raw as { id: unknown }).id : undefined;
        const where = typeof rawId === 'string' ? `case "${rawId}"` : `case #${index + 1}`;
        const parsed = EvalCaseSchema.safeParse(raw);
        if (!parsed.success) throw new Error(`${file}: ${where}: ${describeIssues(parsed.error)}`);
        const previous = firstSeen.get(parsed.data.id);
        if (previous !== undefined) throw new Error(`${file}: duplicate case id "${parsed.data.id}" (first defined in ${previous})`);
        firstSeen.set(parsed.data.id, file);
        cases.push(parsed.data);
      });
    }
  }
  return cases;
}
