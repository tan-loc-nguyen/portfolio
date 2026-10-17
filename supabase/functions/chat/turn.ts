// What happens to an admitted request (D12, D16, D17, D18, D30, D32): reserve spend, call the model, stream its events,
// settle, persist the turn, log an unanswered question, send the notices and `done`. Runtime-neutral: no Deno globals.
//
// Contract with handler.ts (Task 6.1): the heartbeat is already running; this runner owns the in-flight lock (`db.finish`,
// called exactly once on every path, BEFORE `done` so the visitor's next message cannot race into `busy`) and sends exactly
// one `done`, last.
import { CHAT_CONFIG, LIMITS, buildMessagesRequest, log, redactPii, runChatTurn } from '@portfolio/shared/chat';
import type { CorpusDoc, TurnResult } from '@portfolio/shared/chat';
import type { AdmittedTurn, ChatDb, TurnRunner } from './handler.ts';
import { knownCostUsd, reservationUsd, withSpendReservation } from './spend.ts';
import { errorKind } from './util.ts';

type Verdict = { complete: boolean; retryable: boolean };

/** Releases the session's in-flight lock (`finish` is idempotent). A failure is logged by step only: it must never block the answer. */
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
    // Everything expected is handled inside converse; this is the net for the unexpected (a bug, a throwing clock).
    log('chat.model_error', { step: 'turn', kind: errorKind(err) });
    ctx.send({ type: 'notice', kind: 'unavailable' });
  } finally {
    await releaseLock(ctx.db, ctx.sessionId);
  }
  ctx.send({ type: 'done', complete: verdict.complete, retryable: verdict.retryable, visitorMessages: ctx.visitorMessages });
};

/** A failure before the model call: say `unavailable` (the visitor can retry), `done` follows. */
function unavailable(ctx: AdmittedTurn): Verdict {
  ctx.send({ type: 'notice', kind: 'unavailable' });
  return { complete: false, retryable: true };
}

/** The visitor left before the model was called: nothing to say to anyone. */
function abandoned(): Verdict {
  log('chat.client_abort', { step: 'before_model' });
  return { complete: false, retryable: true };
}

async function converse(ctx: AdmittedTurn): Promise<Verdict> {
  const { db, signal } = ctx;
  const startedAt = ctx.now().getTime();
  if (signal.aborted) return abandoned();

  // 1. The corpus (memoised per version by the handler). No docs, no answer.
  let docs: CorpusDoc[];
  try {
    docs = await db.docs(ctx.versionId);
    if (docs.length === 0) throw Object.assign(new Error('empty corpus'), { name: 'EmptyCorpus' });
  } catch (err) {
    log('chat.db_error', { step: 'docs', kind: errorKind(err) });
    return unavailable(ctx);
  }
  if (signal.aborted) return abandoned();

  // 2. The worst-case price of this request. Nothing is reserved yet, so a failure here has nothing to release.
  // `runChatTurn` builds the same request with the same `today`, so a `today` that cannot build fails HERE, before the
  // reservation, and never after it.
  let reserveUsd: number;
  try {
    const request = buildMessagesRequest(docs, ctx.history, ctx.message, CHAT_CONFIG, ctx.today);
    reserveUsd = reservationUsd(CHAT_CONFIG.model, JSON.stringify(request), LIMITS.maxTokens);
  } catch (err) {
    log('chat.model_error', { step: 'estimate', kind: errorKind(err) });
    return unavailable(ctx);
  }

  // 3. Reserve, call the model and stream (the helper settles or releases exactly once).
  let entered = false;
  let neverCalled = false; // the visitor left before the model call: the only "abandoned" outcome
  let firstTextAt: number | null = null;
  let spend;
  try {
    spend = await withSpendReservation(db, reserveUsd, async () => {
      entered = true;
      // Aborted before the request started: the model was provably never called, so the reservation is released.
      if (signal.aborted) {
        neverCalled = true;
        return { value: null as TurnResult | null, costUsd: null, billable: false };
      }
      const turn = runChatTurn({ client: ctx.anthropic, docs, history: ctx.history, question: ctx.message, cfg: CHAT_CONFIG, today: ctx.today, signal });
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
        // runChatTurn never throws for model failures; this is a failure of ours (e.g. an invalid event). Stop the model
        // call; its cost is unknown, so the reservation is settled in full.
        log('chat.model_error', { step: 'turn', kind: errorKind(err) });
        try {
          await turn.return(null as unknown as TurnResult);
        } catch {
          // best effort
        }
      }
      // The reservation is released only when the call provably cost nothing: the API refused it before any stream event
      // and its HTTP status says so (`rejectedBeforeStream`). Every other end settles (at the real cost when it is known).
      return { value: result, costUsd: knownCostUsd(result), billable: result?.rejectedBeforeStream !== true };
    });
  } catch (err) {
    if (entered) throw err; // the reservation was already settled; the runner's net answers the visitor
    log('chat.db_error', { step: 'reserve', kind: errorKind(err) });
    return unavailable(ctx);
  }

  if (!spend.reserved) {
    ctx.send({ type: 'notice', kind: 'spend_cap' });
    return { complete: false, retryable: false };
  }
  if (neverCalled) return abandoned(); // released because the visitor left before the model call: nothing to say to anyone

  // 4. The answer is out and paid for. Notices first (the visitor sees them at once), then persistence; none of it can
  // take the answer away.
  const turn = spend.value;
  const complete = turn?.complete === true;
  if (ctx.nudge) ctx.send({ type: 'notice', kind: 'nudge' });
  if (!complete) ctx.send({ type: 'notice', kind: 'unavailable' });
  if (signal.aborted) log('chat.client_abort', { step: 'during_model' });

  await persist(ctx, turn, complete);
  if (turn?.handoff === 'not_in_corpus') await logUnanswered(ctx);

  log('chat.done', {
    versionId: ctx.versionId,
    complete,
    costUsd: spend.settledUsd ?? 0, // a released reservation cost nothing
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

/** The assistant's stored text blocks, PII-redacted like everything else we keep (D30). */
function redactedBlocks(blocks: unknown[]): { type: 'text'; text: string }[] {
  return blocks.flatMap((block) => {
    const text = (block as { text?: unknown } | null)?.text;
    return typeof text === 'string' ? [{ type: 'text' as const, text: redactPii(text) }] : [];
  });
}

/**
 * Saves the turn as a user row then an assistant row (D30), both redacted. The assistant row is written even when empty or
 * incomplete (`complete:false`): the database then drops the pair from replayed history, and the owner can still see what
 * happened. If the user row fails the assistant row is not written (no answer without its question). Never read back an
 * insert (chat_messages is insert-only for the service role). A failure is logged and swallowed.
 */
async function persist(ctx: AdmittedTurn, turn: TurnResult | null, complete: boolean): Promise<void> {
  try {
    await ctx.db.saveTurn(ctx.sessionId, { role: 'user', content: [{ type: 'text', text: redactPii(ctx.message) }], versionId: ctx.versionId, complete: true });
    await ctx.db.saveTurn(ctx.sessionId, { role: 'assistant', content: redactedBlocks(turn?.assistantContent ?? []), versionId: ctx.versionId, complete });
  } catch (err) {
    log('chat.db_error', { step: 'save_turn', kind: errorKind(err) });
  }
}

/** D17: the question behind a `not_in_corpus` handoff, redacted first and then cut to the message limit (redaction can lengthen it). */
async function logUnanswered(ctx: AdmittedTurn): Promise<void> {
  try {
    const question = [...redactPii(ctx.message)].slice(0, LIMITS.maxMessageChars).join('');
    await ctx.db.logUnanswered(ctx.sessionId, question, ctx.versionId);
  } catch (err) {
    log('chat.db_error', { step: 'log_unanswered', kind: errorKind(err) });
  }
}
