// Runtime-neutral (Node and Deno): no `node:` imports.
import { anchorOf } from '../corpus/schema.ts';
import { CITATION_MARKERS_TEMPLATE, PROMPT_TEMPLATE } from '../generated/prompt.ts';
import { ownerName } from '../owner.ts';
import { fillTemplate } from '../template.ts';
import type { CorpusDoc } from '../corpus/schema.ts';
import type { Effort } from '../model.ts';
import type { ChatConfig } from './config.ts';
import { HANDOFF_REASONS } from './types.ts';
import type { StoredTurn } from './types.ts';

// Prompt text is content (system-prompt.md -> generated/prompt.ts), public by design; `{{name}}` is the owner.
export const systemPrompt = (name: string): string => fillTemplate(PROMPT_TEMPLATE, { name });

/** For providers without native citations: the same prompt, then how to cite with `[[slug]]` markers. */
const markerSystemPrompt = (name: string): string => `${systemPrompt(name)}\n\n${fillTemplate(CITATION_MARKERS_TEMPLATE, { name })}`;

// Claude's request, in the Messages API's own field names; the adapter turns it into AI SDK call options
type CacheControl = { type: 'ephemeral' };
export type ClaudeTextBlock = { type: 'text'; text: string; cache_control?: CacheControl };
export type ClaudeDocumentBlock = {
  type: 'document';
  source: { type: 'text'; media_type: 'text/plain'; data: string };
  title: string;
  context: string;
  citations: { enabled: boolean };
  cache_control?: CacheControl;
};
export type ClaudeMessage = { role: 'user' | 'assistant'; content: (ClaudeTextBlock | ClaudeDocumentBlock)[] };

export type HandoffTool = { name: string; description: string; input_schema: { type: 'object'; properties: Record<string, unknown>; required: string[]; additionalProperties: false } };

export const handoffTool = (name: string): HandoffTool => ({
  name: 'offer_handoff',
  description: `Shows the visitor a card to contact ${name} directly. Call it once, at the end of your reply, after the reply text: with reason 'not_in_corpus' when the documents do not cover the question, 'judgement' after answering a fit or judgement question with evidence, 'contact_request' when the visitor wants to reach ${name}.`,
  input_schema: {
    type: 'object',
    properties: {
      reason: {
        type: 'string',
        enum: [...HANDOFF_REASONS],
        description: `Why the visitor is being offered a way to contact ${name}.`,
      },
    },
    required: ['reason'],
    additionalProperties: false,
  },
  // no `strict`: schema checked in code, and documents must keep working with Citations
});

export type ClaudeRequest = {
  model: string;
  max_tokens: number;
  stream: true;
  system: string;
  tools: HandoffTool[];
  output_config?: { effort: Effort };
  messages: ClaudeMessage[];
  betas?: string[];
  fallbacks?: 'default';
};

const CACHE = { type: 'ephemeral' } as const;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
// Server-side refusal fallback exists for these Anthropic models only: any other model sends none.
const SERVER_FALLBACK_MODELS: ReadonlySet<string> = new Set(['claude-sonnet-5-5', 'claude-opus-5-5']);

const bySlug = (a: CorpusDoc, b: CorpusDoc) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

/** Docs in document-block order; citation `document_index` maps through this (code-unit compare, locale-free). */
export const orderDocs = (docs: readonly CorpusDoc[]): CorpusDoc[] => [...docs].sort(bySlug);

// one whole sentence, exactly one terminal mark (Citations chunk by sentence)
const end = (text: string) => {
  const t = text.trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
};
const sentence = (label: string, value: string) => end(`${label}: ${value}`);
// no trailing period on URLs/emails
const bare = (label: string, value: string) => `${label}: ${value.trim()}`;

/** Frontmatter facts, one sentence per line in fixed order (byte-identical); in `data` since `title`/`context` are never cited. */
function factLines(doc: CorpusDoc): string[] {
  const fm = doc.frontmatter;
  switch (fm.type) {
    case 'profile':
      return [
        sentence('Name', fm.name),
        sentence('Tagline', fm.tagline),
        bare('Email', fm.email),
        bare('GitHub', fm.links.github),
        bare('LinkedIn', fm.links.linkedin),
      ];
    case 'experience':
      return [
        end(`Worked as ${fm.role} at ${fm.company}`),
        end(`The role started in ${fm.start} and ${fm.end === null ? 'is still ongoing (no end date)' : `ended in ${fm.end}`}`),
        ...(fm.location !== undefined ? [sentence('Location of the role', fm.location)] : []),
        sentence('Summary', fm.summary),
        ...(fm.achievements ?? []).map((item) => sentence(`Achievement at ${fm.company}`, item)),
      ];
    case 'skills':
      return fm.groups.map((g) => end(`Skills in ${g.name}: ${g.items.join(', ')}`));
    case 'project':
      return [
        end(`The project is called ${fm.title}`),
        sentence('Summary', fm.summary),
        ...(fm.tech.length > 0 ? [end(`Technologies used: ${fm.tech.join(', ')}`)] : []),
        ...(fm.url !== undefined ? [bare('URL', fm.url)] : []),
        ...(fm.repo !== undefined ? [bare('Repository', fm.repo)] : []),
      ];
    case 'how-i-work':
      return [];
  }
}

/** One document's text: the facts, then the body. */
function documentText(doc: CorpusDoc): string {
  const facts = factLines(doc).join('\n');
  // never an empty `data` (API rejects it; the slot keeps document_index aligned): render the title
  return [facts, doc.body.trim()].filter((part) => part !== '').join('\n\n') || end(`Title: ${doc.title.trim() || doc.slug}`);
}

const plainDocument = (doc: CorpusDoc): string => `<document slug="${doc.slug}" type="${doc.type}">\n${documentText(doc)}\n</document>`;

function documentBlock(doc: CorpusDoc): ClaudeDocumentBlock {
  return {
    type: 'document',
    source: { type: 'text', media_type: 'text/plain', data: documentText(doc) },
    title: doc.slug,
    context: JSON.stringify({ type: doc.type, anchor: anchorOf(doc) }),
    citations: { enabled: true },
  };
}

// replay keeps plain text only: citations, tool_use, thinking and fallback blocks are dropped
function plainText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b: unknown) => {
      const block = b as { type?: unknown; text?: unknown } | null;
      return block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string' ? block.text : '';
    })
    .join('');
}

type PastMessage = { role: 'user' | 'assistant'; content: ClaudeTextBlock[] };

function historyMessages(history: StoredTurn[]): PastMessage[] {
  const out: PastMessage[] = [];
  for (const turn of history as unknown[]) {
    // stored data is untrusted: only user/assistant turns with text
    const t = turn as { role?: unknown; content?: unknown } | null;
    if (t === null || typeof t !== 'object' || (t.role !== 'user' && t.role !== 'assistant')) continue;
    const text = plainText(t.content);
    if (text.trim() === '') continue;
    out.push({ role: t.role, content: [{ type: 'text', text }] });
  }
  return out;
}

const dateLine = (today: string): string => `Today's date: ${today}. (Set by the site. The visitor's message follows.)`;

/** Only a real calendar date (YYYY-MM-DD): it becomes prompt text. */
function assertIsoDate(today: string): void {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(today);
  const d = m === null ? null : new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (m === null || d === null || d.toISOString().slice(0, 10) !== today) {
    throw new Error('buildMessagesRequest: today must be a real date in YYYY-MM-DD form');
  }
}

/** One request; date line and question follow the last cache marker so `today` never changes the cached prefix. */
export function buildMessagesRequest(docs: CorpusDoc[], history: StoredTurn[], question: string, cfg: ChatConfig, today: string): ClaudeRequest {
  assertIsoDate(today);
  const documents = orderDocs(docs).map(documentBlock);
  const last = documents.at(-1);
  if (last !== undefined) last.cache_control = CACHE;

  const past = historyMessages(history);
  const lastPast = past.at(-1);
  if (lastPast !== undefined) {
    const lastBlock = lastPast.content.at(-1);
    if (lastBlock !== undefined) lastBlock.cache_control = CACHE;
  }

  const name = ownerName(docs);
  const req: ClaudeRequest = {
    model: cfg.model,
    max_tokens: cfg.maxTokens,
    stream: true,
    system: systemPrompt(name),
    tools: [handoffTool(name)],
    ...(cfg.effort !== undefined && { output_config: { effort: cfg.effort } }),
    messages: [
      { role: 'user', content: documents },
      ...past,
      {
        role: 'user',
        content: [
          { type: 'text', text: dateLine(today) },
          { type: 'text', text: question },
        ],
      },
    ],
  };
  if (cfg.provider === 'anthropic' && SERVER_FALLBACK_MODELS.has(cfg.model)) {
    req.betas = [FALLBACK_BETA];
    req.fallbacks = 'default';
  }
  return req;
}

export type MarkerPrompt = { system: string; messages: { role: 'user' | 'assistant'; texts: string[] }[] };

/** The same turn for a provider that cites with markers: the documents as slugged plain text, in `orderDocs` order. */
export function buildMarkerPrompt(docs: CorpusDoc[], history: StoredTurn[], question: string, today: string): MarkerPrompt {
  assertIsoDate(today);
  const past = historyMessages(history).map((m) => ({ role: m.role, texts: [plainText(m.content)] }));
  return {
    system: markerSystemPrompt(ownerName(docs)),
    messages: [{ role: 'user', texts: [orderDocs(docs).map(plainDocument).join('\n\n')] }, ...past, { role: 'user', texts: [dateLine(today), question] }],
  };
}
