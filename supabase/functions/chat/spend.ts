// The spend ledger around one model call (D18, D32). Runtime-neutral: no Deno globals.
//
// Money rules (Task 6.2 controller rulings):
//  - The reservation is the worst case of DOUBLE the token estimate (`SAFETY_FACTOR`): citations-enabled documents cost
//    ~1.6x what `estimateTokens` (length / 3) suggests.
//  - A reservation is released ONLY when the model call was provably never made. A call that may have been billed is
//    settled: at the computed cost when the usage is final and no fallback model was involved (rounded UP to 6 decimals,
//    even above the reservation), else at the RESERVED amount (the real cost is unknown).
//  - Exactly one settle-or-release per reservation; their errors are logged and swallowed (the daily stale sweep settles
//    an open reservation at its reserved amount).
import { LIMITS, estimateTokens, log, worstCaseUsd } from '@portfolio/shared/chat';
import type { ModelId, TurnResult } from '@portfolio/shared/chat';
import type { ChatDb } from './handler.ts';
import { errorKind } from './util.ts';

/** The token estimate is multiplied by this before pricing the worst case. */
export const SAFETY_FACTOR = 2;

/** Rounds a dollar amount UP to 6 decimals (the ledger's precision): never below the true amount. */
export function ceilUsd(usd: number): number {
  // toFixed(6) removes float noise (50000.00000000001) without ever rounding a real fraction down.
  return Math.ceil(Number((usd * 1e6).toFixed(6))) / 1e6;
}

/**
 * The amount to reserve for one turn: the worst case for `SAFETY_FACTOR` times the estimated tokens of `requestText` (the
 * request as sent: system prompt, documents, history, question) plus a full `maxTokens` of output. Throws when the model's
 * worst case is not priceable (Haiku above 100K estimated tokens): the caller must not call the model then.
 */
export function reservationUsd(model: ModelId, requestText: string, maxTokens: number): number {
  const tokens = Math.ceil(estimateTokens(requestText) * SAFETY_FACTOR);
  return ceilUsd(worstCaseUsd(model, tokens, maxTokens));
}

/**
 * The real cost of a turn, or null when it is unknown: no result, no usage, usage not final (a dying stream reports only
 * placeholder output tokens), a fallback model involved (its tokens may not be in the usage), or an unusable price.
 */
export function knownCostUsd(result: Pick<TurnResult, 'usage' | 'usageFinal' | 'fallbackSeen' | 'costUsd'> | null): number | null {
  if (result === null || result.usage === null || !result.usageFinal || result.fallbackSeen) return null;
  return isUsableCost(result.costUsd) ? result.costUsd : null;
}

function isUsableCost(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x >= 0;
}

/**
 * What `fn` reports: its value, the real cost (null = unknown) and whether the model call may have been billed. `billable:
 * false` means the call was provably never made (the only case that releases).
 */
export type SpendOutcome<T> = { value: T; costUsd: number | null; billable: boolean };

export type SpendResult<T> = { reserved: false } | { reserved: true; value: T; /** What the ledger was settled at; null when released. */ settledUsd: number | null };

/**
 * Reserves `amountUsd` (rounded up to 6 decimals) against the monthly cap, runs `fn`, and settles or releases exactly once.
 * Returns `{ reserved: false }` (without running `fn`) when the cap would be exceeded. A throwing or unusable `reserve` throws
 * to the caller, before `fn`: nothing is reserved then. If `fn` throws, the call may have been billed, so the reservation is
 * settled at the reserved amount and the error rethrown.
 */
export async function withSpendReservation<T>(db: Pick<ChatDb, 'reserve' | 'settle' | 'release'>, amountUsd: number, fn: () => Promise<SpendOutcome<T>>): Promise<SpendResult<T>> {
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) throw new Error('withSpendReservation: amount must be a positive number');
  const amount = ceilUsd(amountUsd);
  const id = await db.reserve(amount, LIMITS.spendCapUsd);
  if (id === null) return { reserved: false };
  // settle/release must never see a null or empty id (the database raises for an unknown id): fail closed before the model.
  if (typeof id !== 'string' || id === '') throw new Error('withSpendReservation: reserve returned no usable reservation id');

  let outcome: SpendOutcome<T>;
  try {
    outcome = await fn();
  } catch (err) {
    await settle(db, id, amount);
    throw err;
  }
  if (!outcome.billable) {
    await release(db, id);
    return { reserved: true, value: outcome.value, settledUsd: null };
  }
  const settledUsd = isUsableCost(outcome.costUsd) ? ceilUsd(outcome.costUsd) : amount;
  await settle(db, id, settledUsd);
  return { reserved: true, value: outcome.value, settledUsd };
}

async function settle(db: Pick<ChatDb, 'settle'>, id: string, usd: number): Promise<void> {
  try {
    await db.settle(id, usd);
  } catch (err) {
    log('chat.db_error', { step: 'settle', kind: errorKind(err) });
  }
}

async function release(db: Pick<ChatDb, 'release'>, id: string): Promise<void> {
  try {
    await db.release(id);
  } catch (err) {
    log('chat.db_error', { step: 'release', kind: errorKind(err) });
  }
}
