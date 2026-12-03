// Runtime-neutral: this file must also run on Deno (`npm:zod`), so no `node:` imports.
import { z } from 'zod';

const DOC_TYPES = ['profile', 'experience', 'skills', 'project', 'how-i-work'] as const;
export type DocType = (typeof DOC_TYPES)[number];

/** Page section ids; no authored anchor may equal one of these. */
export const RESERVED_ANCHORS = ['top', 'experience', 'skills', 'projects', 'contact'] as const;

const KEBAB_CASE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const text = z.string().trim().min(1, 'must not be empty');
const textList = z.array(text);
const httpUrl = z.url({ protocol: /^https?$/, error: 'must be an http(s) URL' });
const month = z.string().regex(MONTH, 'must be a month in YYYY-MM format');
const anchor = z
  .string()
  .regex(KEBAB_CASE, 'must be kebab-case (lowercase letters and digits separated by single hyphens)')
  .refine((value) => !(RESERVED_ANCHORS as readonly string[]).includes(value), {
    error: `is reserved for a page section (${RESERVED_ANCHORS.join(', ')})`,
  });

const EXAMPLE_QUESTIONS_MESSAGE = 'must contain 1 to 3 example questions';

const profileSchema = z.strictObject({
  type: z.literal('profile'),
  title: text,
  name: text,
  tagline: text,
  email: z.email(),
  links: z.strictObject({ github: httpUrl, linkedin: httpUrl }),
  example_questions: z.array(text).min(1, EXAMPLE_QUESTIONS_MESSAGE).max(3, EXAMPLE_QUESTIONS_MESSAGE),
});

const experienceSchema = z
  .strictObject({
    type: z.literal('experience'),
    title: text,
    company: text,
    role: text,
    start: month,
    end: month.nullable(),
    location: text.optional(),
    anchor,
    summary: text,
    achievements: textList.min(1, 'must list at least one achievement (or leave the key out)').optional(),
  })
  .superRefine((value, ctx) => {
    if (value.end !== null && MONTH.test(value.start) && MONTH.test(value.end) && value.end < value.start) {
      ctx.addIssue({
        code: 'custom',
        path: ['end'],
        message: `end (${value.end}) is before start (${value.start})`,
      });
    }
  });

const skillsSchema = z.strictObject({
  type: z.literal('skills'),
  title: text,
  groups: z.array(z.strictObject({ name: text, items: textList.min(1, 'must list at least one item') })).min(1),
});

const projectSchema = z.strictObject({
  type: z.literal('project'),
  title: text,
  summary: text,
  tech: textList,
  url: httpUrl.optional(),
  repo: httpUrl.optional(),
  order: z.number(),
  anchor,
});

const howIWorkSchema = z.strictObject({
  type: z.literal('how-i-work'),
  title: text,
});

const FRONTMATTER_SCHEMAS = {
  profile: profileSchema,
  experience: experienceSchema,
  skills: skillsSchema,
  project: projectSchema,
  'how-i-work': howIWorkSchema,
} as const satisfies Record<DocType, z.ZodType>;

export type Frontmatter = {
  [T in DocType]: z.infer<(typeof FRONTMATTER_SCHEMAS)[T]>;
}[DocType];

export type CorpusDoc = {
  slug: string;
  type: DocType;
  title: string;
  url: string | null;
  frontmatter: Frontmatter;
  body: string;
};

export type CorpusError = { slug: string; message: string };
type CorpusValidation = { ok: true } | { ok: false; errors: CorpusError[] };

export function isDocType(value: unknown): value is DocType {
  return typeof value === 'string' && (DOC_TYPES as readonly string[]).includes(value);
}

export function unknownTypeMessage(type: unknown): string {
  return `unknown type '${String(type)}' (v1 supports: ${DOC_TYPES.join(', ')})`;
}

function formatIssue(issue: z.core.$ZodIssue): string {
  if (issue.code === 'unrecognized_keys') {
    return `frontmatter has unknown key(s): ${issue.keys.join(', ')}`;
  }
  const path = issue.path.map(String).join('.');
  return path === '' ? issue.message : `${path}: ${issue.message}`;
}

/** Validates one frontmatter object against the schema for `type`; returns human-readable messages. */
export function checkFrontmatter(
  type: DocType,
  frontmatter: unknown,
): { ok: true; frontmatter: Frontmatter } | { ok: false; messages: string[] } {
  const result = FRONTMATTER_SCHEMAS[type].safeParse(frontmatter);
  if (result.success) return { ok: true, frontmatter: result.data };
  return { ok: false, messages: result.error.issues.map(formatIssue) };
}

/** The page anchor of a doc: fixed for profile/skills, authored for experience/project, none for how-i-work. */
export function anchorOf(doc: CorpusDoc): string | null {
  switch (doc.frontmatter.type) {
    case 'profile':
      return 'top';
    case 'skills':
      return 'skills';
    case 'experience':
    case 'project':
      return doc.frontmatter.anchor;
    case 'how-i-work':
      return null;
  }
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    groups.set(k, [...(groups.get(k) ?? []), item]);
  }
  return groups;
}

/** Validates every doc's frontmatter plus the rules that span docs (slugs, anchors, exactly one profile). */
export function validateCorpus(docs: readonly CorpusDoc[]): CorpusValidation {
  const errors: CorpusError[] = [];
  const valid: CorpusDoc[] = [];

  for (const doc of docs) {
    if (!isDocType(doc.type)) {
      errors.push({ slug: doc.slug, message: unknownTypeMessage(doc.type) });
      continue;
    }
    const checked = checkFrontmatter(doc.type, doc.frontmatter);
    if (checked.ok) {
      valid.push(doc);
    } else {
      for (const message of checked.messages) errors.push({ slug: doc.slug, message });
    }
  }

  for (const [slug, group] of groupBy([...docs], (d) => d.slug)) {
    if (group.length > 1) {
      errors.push({ slug, message: `duplicate slug '${slug}' (${group.length} docs share it)` });
    }
  }

  const profiles = docs.filter((d) => d.type === 'profile');
  if (profiles.length === 0) {
    errors.push({ slug: '(corpus)', message: 'the corpus needs exactly one profile doc, found none' });
  } else if (profiles.length > 1) {
    const slugs = profiles.map((d) => d.slug).join(', ');
    for (const profile of profiles) {
      errors.push({
        slug: profile.slug,
        message: `the corpus needs exactly one profile doc, found ${profiles.length} (${slugs})`,
      });
    }
  }

  const byAnchor = groupBy(
    valid.filter((d) => anchorOf(d) !== null),
    (d) => anchorOf(d) as string,
  );
  for (const [name, group] of byAnchor) {
    if (group.length < 2) continue;
    const slugs = group.map((d) => d.slug).join(', ');
    for (const doc of group) {
      errors.push({ slug: doc.slug, message: `duplicate anchor '${name}' (used by ${slugs})` });
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
