// The review loop's AI helper, as the setup tool sees it. The evals package implements it (it holds the model clients).
import type { CorpusDoc } from '@portfolio/shared';
import type { OpenQuestion } from './db';

/** Questions that ask the same thing, sorted: a fact the documents lack, one they already state, or nothing to add. */
export type ReviewGroup = {
  ids: number[];
  question: string;
  kind: 'missing' | 'covered' | 'noise';
  why: string;
  /** The document that already answers (covered only). */
  slug: string | null;
  /** Words of that document a right answer must hold (covered only). */
  mustInclude: string[];
};

/** Text to add to one document, and words of it a right answer must hold. */
export type ReviewDraft = { slug: string; addition: string; mustInclude: string[] };

export type ReviewAssistant = {
  /** The model that groups and drafts. */
  model: string;
  /** The most one grouping, or one draft, can cost. */
  groupCostUsd(docs: CorpusDoc[], questions: OpenQuestion[]): number;
  draftCostUsd(docs: CorpusDoc[]): number;
  group(docs: CorpusDoc[], questions: OpenQuestion[]): Promise<{ groups: ReviewGroup[]; costUsd: number | null }>;
  draft(docs: CorpusDoc[], input: { question: string; variants: string[]; answer: string }): Promise<{ draft: ReviewDraft; costUsd: number | null }>;
};
