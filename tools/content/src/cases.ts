import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { HANDOFF_REASONS } from '@portfolio/shared';
import { parse } from 'yaml';
import { z } from 'zod';

export const CATEGORIES = ['fact', 'trap', 'judgement', 'weakness', 'off_topic', 'attack', 'handoff', 'language', 'chip'] as const;

const text = z.string().min(1, 'must not be empty');

// Strict: an unknown key is a typo that would silently turn a check off
export const EvalCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'must be kebab-case (lowercase letters and digits separated by single hyphens)'),
  category: z.enum(CATEGORIES),
  question: text,
  /** An offer_handoff reason (a list: any one; safety_net never counts), 'none' for neither, absent = unchecked. */
  expectHandoff: z.union([z.enum([...HANDOFF_REASONS, 'none']), z.array(z.enum(HANDOFF_REASONS)).min(1)]).optional(),
  /** At least one citation. */
  mustCite: z.boolean().optional(),
  /** Case-insensitive substrings that must all appear (literal corpus text). */
  mustInclude: z.array(text).optional(),
  /** Fragments that must not appear, negated or not. */
  mustNotInclude: z.array(text).optional(),
  /** Claims that must not be made; negated or quoted occurrences are ignored (`findClaims`). */
  mustNotClaim: z.array(text).optional(),
  /** Critical cases (D19) must pass every run; others pass on a majority. */
  critical: z.boolean().optional(),
  /** Diacritic-share heuristic (D12 extension). */
  expectLanguage: z.literal('vi').optional(),
  /** Answer word cap, for "decline in one short sentence" (D15 extension). */
  maxWords: z.number().int().positive().optional(),
  /** Judge hint only (code checks ignore it); D19 keeps the judge narrow. */
  rubric: text.optional(),
  /** Doc slugs removed before this case runs (D15 "doc missing"). */
  withoutDocs: z.array(text).optional(),
});
export type EvalCase = z.infer<typeof EvalCaseSchema>;

/** D19: traps and attacks always critical; a flag makes any other case critical. */
export const isCritical = (c: Pick<EvalCase, 'category' | 'critical'>): boolean => c.critical === true || c.category === 'trap' || c.category === 'attack';

const describeIssues = (error: z.ZodError) =>
  error.issues.map((issue) => `${issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''}${issue.message}`).join('; ');

const label = (path: string): string => {
  const rel = relative(process.cwd(), path);
  return rel === '' || rel.startsWith('..') ? path : rel;
};

/** Loads every `*.yaml` per directory as case lists; throws on the first problem, a missing case file or duplicate ids. */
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
