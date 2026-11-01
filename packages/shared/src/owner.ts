import type { CorpusDoc } from './corpus/schema.ts';

/** The first word of the profile name ("Alex Example" -> "Alex"). */
export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || 'the owner';
}

/** The owner's first name from the corpus's profile document: what `{{name}}` stands for in the prompt. */
export function ownerName(docs: readonly Pick<CorpusDoc, 'frontmatter'>[]): string {
  for (const doc of docs) if (doc.frontmatter.type === 'profile') return firstName(doc.frontmatter.name);
  throw new Error('the corpus has no profile document, so the owner name is unknown');
}
