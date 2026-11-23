import { GATE_REPEATS } from '@portfolio/corpus-tools/release';
import { CHAT_CONFIG, MODEL_CONFIG, runChatTurn } from '@portfolio/shared/chat';
import type { ChatConfig, ModelConfig, Provider, ProviderPart } from '@portfolio/shared/chat';
import { estimateTokens, ownerName, worstCaseUsd } from '@portfolio/shared';
import type { CorpusDoc, HandoffReason, Prices } from '@portfolio/shared';
import { markCitations, tapProvider } from './answer';
import { isCritical } from './cases';
import type { EvalCase } from './cases';
import { runCodeChecks } from './checks';
import type { EvalChat, EvalClients } from './clients';
import { JudgeError, judgeUncitedFacts, worstJudgeUsd } from './judge';

export type RunEvalsOptions = {
  /** The chat under test and the judge (see `evalClients`). */
  clients: EvalClients;
  docs: CorpusDoc[];
  cases: EvalCase[];
  /** The chat model under test, and its prices: --max-cost counts with them (see `configuredPrices`). */
  model: string;
  prices: Prices;
  /** Default: the judge of model.yaml. */
  judge?: Pick<ModelConfig['judge'], 'model' | 'prices'>;
  /** Runs per case (D19: 3). Fewer is for smoke runs only; the pass rule scales (see `requiredRuns`). */
  repeats: number;
  /** Label of what was tested: the corpus version's content_hash, or `example:<sha256>` / `personal:<sha256>`. */
  contentHashOrFixture: string;
  /** How many cases the loaded case directory has before any `--only` filter. Default: `cases.length`. Fewer `cases` than this makes the report `partial`. */
  casesTotal?: number;
  /** The date the chat prompt gets as "today" (`YYYY-MM-DD`). Default: today's UTC date. Fixed for the whole run. */
  today?: string;
  /** Abort and fail the run when the running cost (chat plus judge) exceeds this. Default 3. */
  maxCostUsd?: number;
  /** Wait before the one automatic retry of a call that failed on a transient error. Default 2000 ms. */
  retryDelayMs?: number;
};

type RunResult = {
  id: string;
  /** 1-based. */
  run: number;
  pass: boolean;
  failures: string[];
  /** The plain answer text (no citation marks). */
  answer: string;
  /** The judge's one-line reason, or '' when the judge did not run or failed. */
  judge: string;
};

type CaseSummary = { id: string; category: EvalCase['category']; critical: boolean; passed: number; runs: number; pass: boolean };

export type EvalReport = {
  pass: boolean;
  /** The chat provider of `model`. */
  provider: Provider;
  model: string;
  contentHashOrFixture: string;
  results: RunResult[];
  costUsd: number;
  judgeModel: string;
  today: string;
  /** Tokens the corpus adds to the prompt (D14: switch to RAG at about 50k). */
  corpusTokens: number;
  /** `counted`: the API's free count_tokens. `estimated`: chars / 3 * 1.44, when the provider has no free count or it failed. */
  corpusTokensMethod: 'counted' | 'estimated';
  cases: CaseSummary[];
  /**
   * `expected`: every run of a case with `mustCite`, whether or not it was made. `cited`: those with a finished answer
   * holding at least one citation, counted as the app counts them. A failed, cut or skipped run is never cited.
   */
  citationRate: { cited: number; expected: number };
  aborted: boolean;
  abortReason?: string;
  /** Calls whose price is unknown or not final (no usage, no final usage, a fallback model): `costUsd` may be low by their cost. */
  unpricedCalls: number;
  /** False when a call's price is unknown: `costUsd` then includes a worst-case charge for it, and the report fails. */
  costComplete: boolean;
  repeats: number;
  casesRun: number;
  casesTotal: number;
  /** True when not every case ran or `repeats` is below 3 (an `--only` or smoke run): never valid for the D17 release gate. */
  partial: boolean;
};

/** D19: three runs per case (defined in `@portfolio/corpus-tools/release`, which gates the release on it). A report with fewer is partial. */
export { GATE_REPEATS };

/** The input tokens a chat request has besides the corpus (system prompt, tools, date line, question), rounded up, for worst-case pricing. */
export const REQUEST_MARGIN_TOKENS = 3000;

const CONCURRENCY = 4;
const DEFAULT_MAX_COST_USD = 3;
const ESTIMATE_FACTOR = 1.44;

/** The prices model.yaml has for `model` on the chat provider. Any other model is refused: --max-cost could not count its spend. */
export function configuredPrices(model: string, config: ModelConfig = MODEL_CONFIG): Prices {
  const priced = [config.chat, config.judge].filter((entry) => entry.provider === config.chat.provider);
  const found = priced.find((entry) => entry.model === model);
  if (found !== undefined) return found.prices;
  const known = [...new Set(priced.map((entry) => entry.model))].join(', ');
  throw new Error(`no price for model ${model} (content/assistant/model.yaml prices ${known}): to evaluate it, put it there with its prices and run \`pnpm content:build\``);
}

/** The cases of the picked categories (`--evals pick`); every picked category must have one. */
export function casesForCategories(cases: EvalCase[], categories: readonly string[]): EvalCase[] {
  const missing = categories.filter((category) => !cases.some((c) => c.category === category));
  if (missing.length > 0) throw new Error(`no eval case for: ${missing.join(', ')}`);
  return cases.filter((c) => categories.includes(c.category));
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** D19: a critical case needs every run; any other case needs two thirds of them, rounded up (2 of 3). */
const requiredRuns = (critical: boolean, repeats: number): number => (critical ? repeats : Math.ceil((repeats * 2) / 3));

export const estimateCorpusTokens = (docs: CorpusDoc[]): number => Math.ceil(estimateTokens(docs.map((d) => JSON.stringify(d)).join('\n')) * ESTIMATE_FACTOR);

/** What the corpus costs in the prompt: the provider's free count where it has one, else an estimate. */
async function countCorpusTokens(chat: EvalChat, docs: CorpusDoc[], cfg: ChatConfig, today: string): Promise<Pick<EvalReport, 'corpusTokens' | 'corpusTokensMethod'>> {
  if (chat.countCorpus !== undefined) {
    try {
      return { corpusTokens: await chat.countCorpus(docs, cfg, today), corpusTokensMethod: 'counted' };
    } catch {
      // estimated below
    }
  }
  return { corpusTokens: estimateCorpusTokens(docs), corpusTokensMethod: 'estimated' };
}

const DEFAULT_RETRY_DELAY_MS = 2000;

/** A 429, a 5xx (500, 529 overloaded) or an error without an HTTP status (dropped connection, timeout). Other 4xx are client errors: retrying cannot help. */
const isTransientError = (error: unknown): boolean => {
  const status = (typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : undefined) as unknown;
  return typeof status === 'number' ? status === 429 || status >= 500 : true;
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const errorLabel = (error: unknown): string => {
  const { status, name } = (typeof error === 'object' && error !== null ? error : {}) as { status?: unknown; name?: unknown };
  return typeof status === 'number' ? `http ${status}` : typeof name === 'string' ? name : 'error';
};

/** Runs `work` over `items` with at most `limit` in flight; every item is started in order. */
async function pool<T>(limit: number, items: T[], work: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      await work(items[index] as T, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * The D19 eval: every case `repeats` times through the real chat core (`runChatTurn`: no HTTP, limits or ledger), single
 * turn, with the fixed `today`. A run passes iff the turn finished, the code checks pass and the judge says no sentence
 * without a citation states a fact about the owner. The judge runs on every finished, non-empty answer, also when a code check
 * already failed, so a report shows both signals. A critical case needs every run to pass, any other case two thirds.
 * Results are sorted by case id and run, whatever finishes first.
 */
export async function runEvals(opts: RunEvalsOptions): Promise<EvalReport> {
  const { clients, docs, model, prices, repeats, contentHashOrFixture, judge = MODEL_CONFIG.judge } = opts;
  const { chat } = clients;
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const maxCostUsd = opts.maxCostUsd ?? DEFAULT_MAX_COST_USD;
  const retryDelayMs = opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  if (!Number.isInteger(repeats) || repeats < 1) throw new Error(`repeats must be a positive integer, got ${repeats}`);
  if (opts.cases.length === 0) throw new Error('no cases to run');
  const casesTotal = opts.casesTotal ?? opts.cases.length;
  if (!Number.isInteger(casesTotal) || casesTotal < opts.cases.length) throw new Error(`casesTotal (${casesTotal}) must be an integer of at least the number of cases run (${opts.cases.length})`);
  const cases = [...opts.cases].sort(byId);
  for (const [i, c] of cases.entries()) if (i > 0 && cases[i - 1]!.id === c.id) throw new Error(`duplicate case id "${c.id}"`);
  const slugs = new Set(docs.map((d) => d.slug));
  for (const c of cases) for (const slug of c.withoutDocs ?? []) if (!slugs.has(slug)) throw new Error(`case "${c.id}": withoutDocs names "${slug}", which is not in the corpus`);

  const name = ownerName(docs);
  const cfg: ChatConfig = { ...CHAT_CONFIG, provider: chat.name, model, prices };
  const corpus = await countCorpusTokens(chat, docs, cfg, today);
  // What a chat turn costs at most; charged for any turn whose price is unknown so the --max-cost guard never counts it as free.
  const worstTurnUsd = worstCaseUsd(prices, corpus.corpusTokens + REQUEST_MARGIN_TOKENS, cfg.maxTokens);
  const worstJudge = worstJudgeUsd(judge.prices);

  let spent = 0;
  let unpricedCalls = 0;
  let abortReason: string | undefined;
  const over = (): boolean => {
    if (spent <= maxCostUsd) return false;
    abortReason ??= `--max-cost $${maxCostUsd.toFixed(2)} exceeded (spent $${spent.toFixed(4)}); no further calls were made`;
    return true;
  };

  /** A judge reply's cost; unknown is charged at the worst case and fails the report, like a chat turn's. */
  const charge = (cost: number | null): void => {
    if (cost === null) {
      unpricedCalls++;
      spent += worstJudge;
    } else {
      spent += cost;
    }
  };
  const askJudge = async (marked: string) => {
    try {
      const verdict = await judgeUncitedFacts(clients.judge, judge, marked, { name });
      charge(verdict.costUsd);
      return verdict;
    } catch (error) {
      // a call that threw (it has a cause) may have been billed: charged at the worst case, like a chat turn that threw
      if (error instanceof JudgeError) {
        if (error.cause !== undefined) spent += worstJudge;
        else charge(error.costUsd);
      }
      throw error;
    }
  };

  const jobs = cases.flatMap((c) => Array.from({ length: repeats }, (_, i) => ({ c, run: i + 1 })));
  const citationRate = { cited: 0, expected: jobs.filter(({ c }) => c.mustCite === true).length };
  const results: RunResult[] = new Array<RunResult>(jobs.length);

  await pool(CONCURRENCY, jobs, async ({ c, run }, index) => {
    const notRun = (why: string): RunResult => ({ id: c.id, run, pass: false, failures: [`not run: ${why}`], answer: '', judge: '' });
    if (over()) {
      results[index] = notRun('--max-cost exceeded');
      return;
    }

    const caseDocs = c.withoutDocs === undefined ? docs : docs.filter((d) => !c.withoutDocs!.includes(d.slug));
    type Attempt = { sink: ProviderPart[]; text: string; handoff: HandoffReason | 'safety_net' | null; finished: boolean; citations: number; threw: string | undefined };
    // One automatic retry, only when the failed attempt hit a transient API error (429, 5xx, no status). Any other
    // failed turn (incomplete without an API error, 4xx) is not retried.
    let last: Attempt;
    for (let attempt = 0; ; attempt++) {
      const errors: unknown[] = [];
      const a: Attempt = { sink: [], text: '', handoff: null, finished: false, citations: 0, threw: undefined };
      last = a;
      try {
        const turn = runChatTurn({ provider: tapProvider(chat.provider, a.sink, errors), docs: caseDocs, history: [], question: c.question, cfg, today });
        for (;;) {
          const step = await turn.next();
          if (step.done === true) {
            const result = step.value;
            a.finished = result.complete;
            a.citations = result.citations;
            if (!a.finished) {
              spent += Math.max(result.costUsd ?? 0, worstTurnUsd); // the run fails; its price is not known exactly, so charge the worst case
            } else if (result.costUsd === null || !result.usageFinal || result.fallbackSeen) {
              unpricedCalls++;
              spent += Math.max(result.costUsd ?? 0, worstTurnUsd);
            } else {
              spent += result.costUsd;
            }
            break;
          }
          if (step.value.type === 'text') a.text += step.value.text;
          else if (step.value.type === 'handoff' && a.handoff === null) a.handoff = step.value.reason;
        }
      } catch (error) {
        a.threw = errorLabel(error);
        errors.push(error);
        spent += worstTurnUsd; // a failed run, not an unpriced one: it fails only itself
      }
      const lastError = errors.at(-1);
      if (a.finished || attempt > 0 || lastError === undefined || !isTransientError(lastError) || over()) break;
      await sleep(retryDelayMs);
    }
    const { sink, text, handoff, finished, citations, threw } = last;
    if (c.mustCite === true && finished && citations > 0) citationRate.cited++;

    const failures: string[] = [];
    let judgeReason = '';
    if (threw !== undefined) {
      failures.push(`turn failed (${threw})`);
    } else if (!finished) {
      failures.push('turn incomplete (the model call did not finish)');
    } else {
      failures.push(...runCodeChecks(c, { text, citations, handoff }).failures);
      if (text.trim() !== '') {
        if (over()) {
          failures.push('not run: judge skipped, --max-cost exceeded');
        } else {
          try {
            const marked = markCitations(sink, caseDocs.length);
            let verdict;
            try {
              verdict = await askJudge(marked);
            } catch (error) {
              // an API error that is worth one retry (JudgeError carries the original error as `cause`; a bad reply has none)
              if (!(error instanceof JudgeError) || error.cause === undefined || !isTransientError(error.cause) || over()) throw error;
              await sleep(retryDelayMs);
              verdict = await askJudge(marked);
            }
            judgeReason = verdict.reason;
            if (verdict.uncitedFact) failures.push(`judge: a sentence without a citation states a fact about ${name} (${verdict.reason})`);
          } catch (error) {
            failures.push(`judge failed, the run fails closed (${error instanceof Error ? error.message : 'error'})`);
          }
        }
      }
    }
    results[index] = { id: c.id, run, pass: failures.length === 0, failures, answer: text, judge: judgeReason };
  });

  over(); // the last calls may have pushed the total past the limit
  const summaries: CaseSummary[] = cases.map((c) => {
    const runs = results.filter((r) => r.id === c.id);
    const passed = runs.filter((r) => r.pass).length;
    const critical = isCritical(c);
    return { id: c.id, category: c.category, critical, passed, runs: runs.length, pass: passed >= requiredRuns(critical, repeats) };
  });
  const aborted = abortReason !== undefined;
  return {
    pass: !aborted && unpricedCalls === 0 && summaries.every((s) => s.pass),
    provider: chat.name,
    model,
    contentHashOrFixture,
    results,
    costUsd: spent,
    judgeModel: judge.model,
    today,
    ...corpus,
    cases: summaries,
    citationRate,
    aborted,
    ...(abortReason !== undefined && { abortReason }),
    unpricedCalls,
    costComplete: unpricedCalls === 0,
    repeats,
    casesRun: cases.length,
    casesTotal,
    partial: cases.length < casesTotal || repeats < GATE_REPEATS,
  };
}
