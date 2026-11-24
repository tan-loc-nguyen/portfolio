// The Claude judge through the production eval clients over a fake `fetch`: what the runner reads from a verdict or a failure.
// These outcomes were seen first on the direct Anthropic SDK. No real call: global fetch throws.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { evalClients } from './clients';
import { JudgeError, judgeUncitedFacts } from './judge';
import { PRICES, configOf, json, judgeReply } from './testkit';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('a real network call');
  });
});
afterEach(() => vi.unstubAllGlobals());

async function ask(respond: () => Response) {
  const clients = evalClients({ chat: 'chat-key', judge: 'judge-key' }, configOf('anthropic', 'anthropic'), async () => respond());
  try {
    return { verdict: await judgeUncitedFacts(clients.judge, { model: 'claude-opus-5-5', prices: PRICES }, 'answer marker-7731', { name: 'Alex', fenceToken: 't' }) };
  } catch (error) {
    if (!(error instanceof JudgeError)) throw error;
    const cause = error.cause as { status?: unknown } | undefined;
    // the runner retries and charges on these: the cause, its status and the cost
    return { failed: { message: error.message, costUsd: error.costUsd, hasCause: cause !== undefined, status: cause?.status }, error };
  }
}

const reply = (over: Record<string, unknown>) => () => json({ ...judgeReply('anthropic'), ...over });
// 1000 tokens in and 100 out at PRICES
const COST = 0.003;
const VERDICT = '{"uncited_fact":false,"reason":"all facts cited"}';

describe('the Claude judge', () => {
  it('reads a verdict and its cost', async () => {
    expect((await ask(reply({}))).verdict).toEqual({ uncitedFact: false, reason: 'all facts cited', costUsd: COST });
  });

  it('joins the text blocks and skips thinking', async () => {
    const content = [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: VERDICT.slice(0, 20) }, { type: 'text', text: VERDICT.slice(20) }];
    expect((await ask(reply({ content }))).verdict).toMatchObject({ uncitedFact: false, costUsd: COST });
  });

  it('counts cache reads and writes', async () => {
    const usage = { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 400, cache_creation_input_tokens: 200 };
    expect((await ask(reply({ usage }))).verdict?.costUsd).toBeCloseTo(COST + (400 * PRICES.cacheRead + 200 * PRICES.cacheWrite) / 1e6, 12);
  });

  it.each(['max_tokens', 'refusal', 'stop_sequence', 'tool_use', 'pause_turn', 'brand_new'])('only end_turn is finished: %s fails, with its cost', async (stop) => {
    expect((await ask(reply({ stop_reason: stop }))).failed).toEqual({ message: `judge did not finish (stop_reason ${stop})`, costUsd: COST, hasCause: false, status: undefined });
  });

  it('a reply that is not the verdict fails with its cost', async () => {
    expect((await ask(reply({ content: [{ type: 'text', text: 'no' }] }))).failed).toEqual({ message: 'judge reply is not JSON', costUsd: COST, hasCause: false, status: undefined });
    expect((await ask(reply({ content: [{ type: 'text', text: '{}' }] }))).failed).toMatchObject({ message: 'judge reply does not match the verdict schema', costUsd: COST });
  });

  it.each([400, 401, 429, 500, 529])('HTTP %i carries that status to the retry rule', async (status) => {
    const { failed } = await ask(() => new Response('{"type":"error","error":{"type":"api_error","message":"echo marker-7731"}}', { status, headers: { 'retry-after-ms': '1' } }));
    expect(failed).toEqual({ message: `judge call failed (http ${status})`, costUsd: 0, hasCause: true, status });
  });

  it.each([
    ['a network failure', () => {
      throw new TypeError('fetch failed marker-7731');
    }],
    ['a 200 body that is not JSON', () => new Response('nope marker-7731', { status: 200, headers: { 'content-type': 'application/json' } })],
    ['a 200 error body', () => json({ type: 'error', error: { type: 'overloaded_error', message: 'marker-7731' } })],
  ])('%s is a failed call with no status', async (_name, respond) => {
    const { failed } = await ask(respond);
    // a cause and cost 0: the runner retries it and charges the worst case
    expect(failed).toEqual({ message: expect.stringMatching(/^judge call failed \([\w.:-]+\)$/), costUsd: 0, hasCause: true, status: undefined });
  }, 20_000);
});
