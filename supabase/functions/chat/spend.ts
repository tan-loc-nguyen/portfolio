// Spend ledger around one model call (D18, D32). Runtime-neutral: no Deno globals.
// Reserve 2x the token estimate (citations cost ~1.6x); release only when the call provably never happened;
// otherwise settle at the computed cost when usage is final and no fallback was used, else at the reserved amount.
import { LIMITS, estimateTokens, log, worstCaseUsd } from '@portfolio/shared/chat';
import type { Prices, TurnResult } from '@portfolio/shared/chat';
import type { ChatDb } from './handler.ts';
import { errorKind } from './util.ts';

/** Multiplier on the token estimate for the worst case. */
export const SAFETY_FACTOR = 2;

/** Rounds UP to 6 decimals (the ledger precision). */
export function ceilUsd(usd: number): number {
  // toFixed(6) removes float noise without rounding a real fraction down
  return Math.ceil(Number((usd * 1e6).toFixed(6))) / 1e6;
}

/** The ledger's smallest amount: model.yaml allows a price of 0, and a reservation of 0 is refused. */
const MIN_RESERVATION_USD = 0.000001;

/** Worst case for SAFETY_FACTOR x estimated tokens plus full output. */
export function reservationUsd(prices: Prices, requestText: string, maxTokens: number): number {
  const tokens = Math.ceil(estimateTokens(requestText) * SAFETY_FACTOR);
  return Math.max(ceilUsd(worstCaseUsd(prices, tokens, maxTokens)), MIN_RESERVATION_USD);
}

/** Real cost, or null when unknown: no usage, usage not final, a fallback model involved, or an unusable price. */
export function knownCostUsd(result: Pick<TurnResult, 'usage' | 'usageFinal' | 'fallbackSeen' | 'costUsd'> | null): number | null {
  if (result === null || result.usage === null || !result.usageFinal || result.fallbackSeen) return null;
  return isUsableCost(result.costUsd) ? result.costUsd : null;
}

function isUsableCost(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x >= 0;
}

/** `billable: false` means the call was provably never made (the only case that releases). */
type SpendOutcome<T> = { value: T; costUsd: number | null; billable: boolean };

type SpendResult<T> = { reserved: false } | { reserved: true; value: T; /** null when released */ settledUsd: number | null };

/** Reserves, runs `fn`, settles or releases once; a throwing `fn` settles at the reserved amount. */
export async function withSpendReservation<T>(db: Pick<ChatDb, 'reserve' | 'settle' | 'release'>, amountUsd: number, fn: () => Promise<SpendOutcome<T>>): Promise<SpendResult<T>> {
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) throw new Error('withSpendReservation: amount must be a positive number');
  const amount = ceilUsd(amountUsd);
  const id = await db.reserve(amount, LIMITS.spendCapUsd);
  if (id === null) return { reserved: false };
  // the database raises on an unknown id: fail closed before the model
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
