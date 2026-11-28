// An admitted request: reserve, model call, stream, settle, persist, notices.
// Owns the in-flight lock: `db.finish` once on every path before `done` (sent once, last).
import { CHAT_CONFIG, LIMITS, log, redactPii, runChatTurn } from '@portfolio/shared/chat';
import type { CorpusDoc, TurnResult } from '@portfolio/shared/chat';
import type { AdmittedTurn, GapSource, ChatDb, TurnRunner } from './handler.ts';
import { knownCostUsd, reservationUsd, withSpendReservation } from './spend.ts';
import { errorKind } from './util.ts';

type Verdict = { complete: boolean; retryable: boolean };

/** Releases the in-flight lock (idempotent); a failure is logged by step and never blocks the answer. */
export async function releaseLock(db: ChatDb, sessionId: string): Promise<void> {
  try {
    await db.finish(sessionId);
  } catch (err) {
    log('chat.db_error', { step: 'finish', kind: errorKind(err) });
  }
}

export const runAdmittedTurn: TurnRunner = async (ctx) => {
  let verdict: Verdict = { complete: false, retryable: true };
  try {
    verdict = await converse(ctx);
  } catch (err) {
    // net for the unexpected (a bug, a throwing clock)
    log('chat.model_error', { step: 'turn', kind: errorKind(err) });
    ctx.send({ type: 'notice', kind: 'unavailable' });
  } finally {
    await releaseLock(ctx.db, ctx.sessionId);
  }
  ctx.send({ type: 'done', complete: verdict.complete, retryable: verdict.retryable, visitorMessages: ctx.visitorMessages });
};

/** Failure before the model call: `unavailable`, then `done`. */
function unavailable(ctx: AdmittedTurn): Verdict {
  ctx.send({ type: 'notice', kind: 'unavailable' });
  return { complete: false, retryable: true };
}

/** Visitor left before the model was called: nothing to say. */
function abandoned(): Verdict {
  log('chat.client_abort', { step: 'before_model' });
  return { complete: false, retryable: true };
}

async function converse(ctx: AdmittedTurn): Promise<Verdict> {
  const { db, signal } = ctx;
  const startedAt = ctx.now().getTime();
  if (signal.aborted) return abandoned();

  // 1. Corpus (memoised per version); no docs, no answer.
  let docs: CorpusDoc[];
  try {
    docs = await db.docs(ctx.versionId);
    if (docs.length === 0) throw Object.assign(new Error('empty corpus'), { name: 'EmptyCorpus' });
  } catch (err) {
    log('chat.db_error', { step: 'docs', kind: errorKind(err) });
    return unavailable(ctx);
  }
  if (signal.aborted) return abandoned();

  // 2. Price the worst case before reserving, so a `today` that cannot build fails here, not after the reservation.
  let reserveUsd: number;
  try {
    const request = ctx.provider.requestText({ docs, history: ctx.history, question: ctx.message, today: ctx.today, config: CHAT_CONFIG });
    reserveUsd = reservationUsd(CHAT_CONFIG.prices, request, LIMITS.maxTokens);
  } catch (err) {
    log('chat.model_error', { step: 'estimate', kind: errorKind(err) });
    return unavailable(ctx);
  }

  // 3. Reserve, call the model and stream (settles or releases exactly once).
  let entered = false;
  let neverCalled = false; // only the "abandoned" outcome
  let firstTextAt: number | null = null;
  let spend;
  try {
    spend = await withSpendReservation(db, reserveUsd, async () => {
      entered = true;
      // aborted before the request started: provably never called, so release
      if (signal.aborted) {
        neverCalled = true;
        return { value: null as TurnResult | null, costUsd: null, billable: false };
      }
      const turn = runChatTurn({ provider: ctx.provider, docs, history: ctx.history, question: ctx.message, cfg: CHAT_CONFIG, today: ctx.today, signal });
      let result: TurnResult | null = null;
      try {
        for (;;) {
          const step = await turn.next();
          if (step.done === true) {
            result = step.value;
            break;
          }
          if (step.value.type === 'text' && firstTextAt === null) firstTextAt = ctx.now().getTime();
          ctx.send(step.value);
        }
      } catch (err) {
        // our own failure (e.g. an invalid event): stop the call; cost unknown, so settle in full
        log('chat.model_error', { step: 'turn', kind: errorKind(err) });
        try {
          await turn.return(null as unknown as TurnResult);
        } catch {
          // best effort
        }
      }
      // release only when the API refused before any stream event (`rejectedBeforeStream`); every other end settles
      return { value: result, costUsd: knownCostUsd(result), billable: result?.rejectedBeforeStream !== true };
    });
  } catch (err) {
    if (entered) throw err; // already settled; the runner's net answers
    log('chat.db_error', { step: 'reserve', kind: errorKind(err) });
    return unavailable(ctx);
  }

  if (!spend.reserved) {
    ctx.send({ type: 'notice', kind: 'spend_cap' });
    return { complete: false, retryable: false };
  }
  if (neverCalled) return abandoned(); // released: nothing to say

  // 4. Answer is out and paid: notices first, then persistence; none of it can take the answer away.
  const turn = spend.value;
  const complete = turn?.complete === true;
  if (ctx.nudge) ctx.send({ type: 'notice', kind: 'nudge' });
  if (!complete) ctx.send({ type: 'notice', kind: 'unavailable' });
  if (signal.aborted) log('chat.client_abort', { step: 'during_model' });

  await persist(ctx, turn, complete);
  const source = gapSource(turn);
  if (source !== null) await logUnanswered(ctx, source, turn);

  log('chat.done', {
    versionId: ctx.versionId,
    complete,
    costUsd: spend.settledUsd ?? 0, // released costs nothing
    ms: ctx.now().getTime() - startedAt,
    ...(firstTextAt !== null && { ttftMs: firstTextAt - startedAt }),
    ...(turn?.usage != null && {
      inputTokens: turn.usage.input_tokens,
      outputTokens: turn.usage.output_tokens,
      ...(turn.usage.cache_read_input_tokens !== undefined && { cacheReadTokens: turn.usage.cache_read_input_tokens }),
      ...(turn.usage.cache_creation_input_tokens !== undefined && { cacheWriteTokens: turn.usage.cache_creation_input_tokens }),
    }),
  });
  return { complete, retryable: !complete };
}

/** The assistant's stored text blocks, PII-redacted like everything else we keep. */
function redactedBlocks(blocks: unknown[]): { type: 'text'; text: string }[] {
  return blocks.flatMap((block) => {
    const text = (block as { text?: unknown } | null)?.text;
    return typeof text === 'string' ? [{ type: 'text' as const, text: redactPii(text) }] : [];
  });
}

/** Saves user then assistant row, redacted; the assistant row is kept even if empty or incomplete. */
async function persist(ctx: AdmittedTurn, turn: TurnResult | null, complete: boolean): Promise<void> {
  try {
    await ctx.db.saveTurn(ctx.sessionId, { role: 'user', content: [{ type: 'text', text: redactPii(ctx.message) }], versionId: ctx.versionId, complete: true });
    await ctx.db.saveTurn(ctx.sessionId, { role: 'assistant', content: redactedBlocks(turn?.assistantContent ?? []), versionId: ctx.versionId, complete });
  } catch (err) {
    log('chat.db_error', { step: 'save_turn', kind: errorKind(err) });
  }
}

/** Whether the owner should review this question: sure when the model says so, otherwise only after a finished answer. */
function gapSource(turn: TurnResult | null): GapSource | null {
  if (turn?.handoff === 'not_in_corpus') return 'not_in_corpus';
  if (!turn?.complete) return null;
  if (turn.handoff === 'judgement') return 'judgement';
  // nothing cited and nothing handed off: a missed gap, or small talk the review sorts out
  return turn.handoff === null && turn.citations === 0 ? 'no_sources' : null;
}

const textOfBlocks = (content: unknown): string => (Array.isArray(content) ? content.map((block) => (block as { text?: unknown } | null)?.text).filter((text) => typeof text === 'string').join('') : '');

/** Redacted, then cut: redaction can lengthen a text. */
const kept = (text: string, max: number) => [...redactPii(text)].slice(0, max).join('');

/** The question, with what is needed to understand it later: the one before it and the reply. */
async function logUnanswered(ctx: AdmittedTurn, source: GapSource, turn: TurnResult | null): Promise<void> {
  try {
    const before = [...ctx.history].reverse().find((entry) => entry.role === 'user');
    const previous = before ? kept(textOfBlocks(before.content), LIMITS.maxMessageChars) : '';
    await ctx.db.logUnanswered(ctx.sessionId, kept(ctx.message, LIMITS.maxMessageChars), ctx.versionId, {
      source,
      previousQuestion: previous === '' ? null : previous,
      reply: kept(textOfBlocks(turn?.assistantContent), LIMITS.savedReplyChars),
    });
  } catch (err) {
    log('chat.db_error', { step: 'log_unanswered', kind: errorKind(err) });
  }
}
