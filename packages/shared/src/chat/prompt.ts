// Runtime-neutral: runs on Node and on Deno (`npm:@anthropic-ai/sdk`), so no `node:` imports, and the SDK is a type-only import.
import type Anthropic from '@anthropic-ai/sdk';
import { anchorOf } from '../corpus/schema.ts';
import { PROMPT_TEMPLATE } from '../generated/prompt.ts';
import { ownerName } from '../owner.ts';
import { fillTemplate } from '../template.ts';
import type { CorpusDoc } from '../corpus/schema.ts';
import type { ModelId } from '../pricing.ts';
import type { ChatConfig } from './config.ts';
import { HANDOFF_REASONS } from './types.ts';
import type { StoredTurn } from './types.ts';

// The prompt text is content (content/assistant/system-prompt.md, built into ../generated/prompt.ts by `pnpm content:build`).
// Its wording follows D2 (third-person assistant), D12 (visitor's language), D14 (documents are the only source), D15
// (evidence, gaps, no verdicts) and D16 (handoff by tool). It is public by design (spec §11): no safeguard depends on it
// staying secret; caps and limits live in code. `{{name}}` is the owner's first name, taken from the corpus's profile.
export const systemPrompt = (name: string): string => fillTemplate(PROMPT_TEMPLATE, { name });

export const handoffTool = (name: string): Anthropic.Tool => ({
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
  // No `strict`: the schema is checked in code instead, and the corpus documents must keep working with Citations (see decisions log).
});

type ChatRequest = Anthropic.Beta.Messages.MessageCreateParamsStreaming;

const CACHE = { type: 'ephemeral' } as const;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
// Server-side refusal fallback exists for these models only (refusals-and-fallback docs, 2026-11-17); Haiku 5.5 has none.
// A Record, so adding a ModelId forces a decision here.
const HAS_SERVER_FALLBACK: Record<ModelId, boolean> = {
  'claude-haiku-5-5': false,
  'claude-sonnet-5-5': true,
  'claude-opus-5-5': true,
};

const bySlug = (a: CorpusDoc, b: CorpusDoc) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

/**
 * The docs in the order their document blocks are sent. A citation's `document_index` counts document blocks in this
 * order, so stream translation (Task 4.2) must map indices through this same function, never through its own sort.
 * Plain code-unit comparison: the order must not depend on the runtime's locale.
 */
export const orderDocs = (docs: readonly CorpusDoc[]): CorpusDoc[] => [...docs].sort(bySlug);

// One whole sentence: ends in exactly one terminal mark, never "Inc.." (Citations chunk plain text by sentence).
const end = (text: string) => {
  const t = text.trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
};
const sentence = (label: string, value: string) => end(`${label}: ${value}`);
// URLs and emails get no trailing period: "https://x/y." reads as part of the link.
const bare = (label: string, value: string) => `${label}: ${value.trim()}`;

/**
 * Facts from the frontmatter, one whole sentence per line, in a fixed order per doc type (never in key order of the
 * object), so the text is byte-identical however the keys arrive. They go into the citable `data` because `title` and
 * `context` are never cited. Page chrome (title, anchor, example questions) is not a fact and is left out.
 */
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
        sentence('Summary', fm.summary),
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

function documentBlock(doc: CorpusDoc): Anthropic.Beta.BetaRequestDocumentBlock {
  const facts = factLines(doc).join('\n');
  // Never an empty `data` (the API rejects empty documents, and the doc must keep its slot so document_index stays aligned):
  // a doc with no facts and no body is rendered as its title.
  const data = [facts, doc.body.trim()].filter((part) => part !== '').join('\n\n') || end(`Title: ${doc.title.trim() || doc.slug}`);
  return {
    type: 'document',
    source: { type: 'text', media_type: 'text/plain', data },
    title: doc.slug,
    context: JSON.stringify({ type: doc.type, anchor: anchorOf(doc) }),
    citations: { enabled: true },
  };
}

// Stored turns hold Anthropic content as returned. A replayed turn is reduced to its plain text: citations are dropped
// (their document indices belong to one request's documents, and 2026-10-21 rejects cited text in user turns), as are
// tool_use (the handoff is a one-shot signal with no tool_result to answer), thinking and fallback blocks.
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

function historyMessages(history: StoredTurn[]): Anthropic.Beta.BetaMessageParam[] {
  const out: Anthropic.Beta.BetaMessageParam[] = [];
  for (const turn of history as unknown[]) {
    // Stored data is not trusted to be well-formed: only user and assistant turns with some text are replayed.
    const t = turn as { role?: unknown; content?: unknown } | null;
    if (t === null || typeof t !== 'object' || (t.role !== 'user' && t.role !== 'assistant')) continue;
    const text = plainText(t.content);
    if (text.trim() === '') continue;
    out.push({ role: t.role, content: [{ type: 'text', text }] });
  }
  return out;
}

/** `today` is text in the prompt, so only a real calendar date (YYYY-MM-DD) is accepted. */
function assertIsoDate(today: string): void {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(today);
  const d = m === null ? null : new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (m === null || d === null || d.toISOString().slice(0, 10) !== today) {
    throw new Error('buildMessagesRequest: today must be a real date in YYYY-MM-DD form');
  }
}

/**
 * One chat request: system prompt, the whole corpus as cited documents (one cache marker on the last), the stored history
 * (a second marker on its last turn) and the final user turn: the site's date line, then the visitor's new question in its
 * own block. Both sit after the last cache marker, so `today` never changes the cached prefix. Visitor text only ever
 * travels in user turns. Pure: the caller supplies `today` (ISO `YYYY-MM-DD`); nothing here reads a clock.
 */
export function buildMessagesRequest(docs: CorpusDoc[], history: StoredTurn[], question: string, cfg: ChatConfig, today: string): ChatRequest {
  assertIsoDate(today);
  const documents = orderDocs(docs).map(documentBlock);
  const last = documents.at(-1);
  if (last !== undefined) last.cache_control = CACHE;

  const past = historyMessages(history);
  const lastPast = past.at(-1);
  if (lastPast !== undefined && Array.isArray(lastPast.content)) {
    const lastBlock = lastPast.content.at(-1);
    if (lastBlock?.type === 'text') lastBlock.cache_control = CACHE;
  }

  const name = ownerName(docs);
  const req: ChatRequest = {
    model: cfg.model,
    max_tokens: cfg.maxTokens,
    stream: true,
    system: systemPrompt(name),
    tools: [handoffTool(name)],
    output_config: { effort: cfg.effort },
    messages: [
      { role: 'user', content: documents },
      ...past,
      {
        role: 'user',
        content: [
          { type: 'text', text: `Today's date: ${today}. (Set by the site. The visitor's message follows.)` },
          { type: 'text', text: question },
        ],
      },
    ],
  };
  if (HAS_SERVER_FALLBACK[cfg.model]) {
    req.betas = [FALLBACK_BETA];
    req.fallbacks = 'default';
  }
  return req;
}
