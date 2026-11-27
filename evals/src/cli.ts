import { realpathSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs as parseNodeArgs } from 'node:util';
import { guardEvalProcess } from '@portfolio/corpus-tools/eval-guard';
import { PROVIDER_KEY_NAMES } from '@portfolio/corpus-tools/eval-keys';
import { MODEL_CONFIG } from '@portfolio/shared/chat';
import type { ModelConfig, Provider } from '@portfolio/shared/chat';
import { loadCases } from './cases';
import { evalClients } from './clients';
import { GATE_REPEATS, configuredPrices, runEvals } from './runner';
import type { EvalReport } from './runner';
import { caseDirsFor, loadSource } from './sources';
import type { SourceSpec } from './sources';

const USAGE = `usage:
  pnpm eval --source example|personal|active|version:<id> --model <id, one that content/assistant/model.yaml prices>
            [--cases <dir>, replaces the default case directories] [--max-cost <usd, default 3>] [--repeats <n, default 3>] [--json <file>] [--only <id,id,...>] [--smoke]
  --only and --repeats below 3 make a partial run, which is refused unless --smoke is given; a smoke run is never valid for the release gate.
  Paid calls. The chat and the judge provider of content/assistant/model.yaml each need <PROVIDER>_EVAL_API_KEY, else <PROVIDER>_API_KEY.`;

export class CliUsageError extends Error {
  constructor(problem: string) {
    super(`${problem}\n${USAGE}`);
    this.name = 'CliUsageError';
  }
}

type Args = {
  source: SourceSpec;
  model: string;
  casesDir: string | undefined;
  maxCostUsd: number;
  repeats: number;
  jsonFile: string | undefined;
  only: string[] | undefined;
  smoke: boolean;
};

function parseSource(value: string): SourceSpec {
  if (value === 'example') return { kind: 'example' };
  if (value === 'personal') return { kind: 'personal' };
  if (value === 'fixtures') throw new CliUsageError('--source fixtures was renamed: use --source example');
  if (value === 'active') return { kind: 'active' };
  const versionId = value.startsWith('version:') ? value.slice('version:'.length) : '';
  if (versionId !== '') return { kind: 'version', versionId };
  throw new CliUsageError('--source must be example, personal, active or version:<id>');
}

export function parseArgs(argv: string[]): Args {
  let parsed;
  try {
    parsed = parseNodeArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        source: { type: 'string' },
        model: { type: 'string' },
        cases: { type: 'string' },
        'max-cost': { type: 'string' },
        repeats: { type: 'string' },
        json: { type: 'string' },
        only: { type: 'string' },
        smoke: { type: 'boolean' },
      },
    });
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  if (positionals.length > 0) throw new CliUsageError(`unexpected argument '${positionals[0]}'`);
  if (values.source === undefined) throw new CliUsageError('--source is required');
  if (values.model === undefined) throw new CliUsageError('--model is required');
  const source = parseSource(values.source);
  const model = values.model;
  if (!/^\S+$/.test(model)) throw new CliUsageError('--model needs a model id, without spaces');

  let maxCostUsd = 3;
  if (values['max-cost'] !== undefined) {
    maxCostUsd = Number(values['max-cost']);
    if (values['max-cost'].trim() === '' || !Number.isFinite(maxCostUsd) || maxCostUsd <= 0) throw new CliUsageError('--max-cost must be a positive number of dollars');
  }
  let repeats = 3;
  if (values.repeats !== undefined) {
    repeats = Number(values.repeats);
    if (!/^\d+$/.test(values.repeats) || repeats < 1) throw new CliUsageError('--repeats must be a positive integer');
  }
  let only: string[] | undefined;
  if (values.only !== undefined) {
    only = values.only.split(',').map((id) => id.trim());
    if (only.some((id) => id === '')) throw new CliUsageError('--only must be a comma-separated list of case ids');
  }
  return { source, model, casesDir: values.cases, maxCostUsd, repeats, jsonFile: values.json, only, smoke: values.smoke === true };
}

/** A partial run (some cases left out, or fewer than 3 repeats) can pass without proving the gate: refuse it unless --smoke says it is meant. Checked before any call is made. */
export function assertGateRun(args: Args, casesRun: number, casesTotal: number): void {
  const partial = casesRun < casesTotal || args.repeats < GATE_REPEATS;
  if (partial && !args.smoke) throw new CliUsageError('this is a partial run (--only, or --repeats below 3): pass --smoke to run it anyway; the result is never valid for the release gate');
}

/** `shared`: the key is also the provider's chat key, so evals count against the live chat's limit. */
type EvalKey = { key: string; shared: boolean };

export const SHARED_KEY_WARNING = 'eval runs count against the same provider limit as your live chat';

/** `<PROVIDER>_EVAL_API_KEY`, else `<PROVIDER>_API_KEY` (spec 13); null when both are unset or blank. */
export function resolveEvalKey(provider: Provider, env: NodeJS.ProcessEnv): EvalKey | null {
  const names = PROVIDER_KEY_NAMES[provider];
  const chat = env[names.chat]?.trim() ?? '';
  const key = env[names.eval]?.trim() || chat;
  return key === '' ? null : { key, shared: key === chat };
}

/**
 * The keys of one eval run: the chat's and the judge's, each that of its own provider. Called once per run, so the shared
 * warning is printed once. Error messages name variables, never values.
 */
export function resolveEvalKeys(env: NodeJS.ProcessEnv, config: ModelConfig = MODEL_CONFIG, warn: (line: string) => void = (line) => console.warn(line)): { chat: string; judge: string } {
  const resolve = (role: 'chat' | 'judge'): EvalKey => {
    const { provider } = config[role];
    const found = resolveEvalKey(provider, env);
    if (found !== null) return found;
    const names = PROVIDER_KEY_NAMES[provider];
    throw new Error(`missing environment variable: ${names.eval} (or ${names.chat}), the key for the ${role} provider ${provider} of content/assistant/model.yaml`);
  };
  const chat = resolve('chat');
  const judge = resolve('judge');
  if (chat.shared || judge.shared) warn(SHARED_KEY_WARNING);
  return { chat: chat.key, judge: judge.key };
}

const RAG_TODO_TOKENS = 50_000; // D14: switch to retrieval at about this corpus size
const clip = (text: string, max = 300) => (text.length > max ? `${text.slice(0, max)}...` : text);

/** The table, the failures, the corpus token count and the cost, as text. */
export function formatReport(report: EvalReport): string {
  const idWidth = Math.max(4, ...report.cases.map((c) => c.id.length));
  const catWidth = Math.max(8, ...report.cases.map((c) => c.category.length));
  const row = (cells: string[]) => `${cells[0]!.padEnd(idWidth)}  ${cells[1]!.padEnd(catWidth)}  ${cells[2]!.padEnd(4)}  ${cells[3]!.padEnd(8)}  ${cells[4]}`;
  const lines = [row(['case', 'category', 'crit', 'runs', 'result'])];
  const failures: string[] = [];
  for (const c of report.cases) {
    const runs = report.results.filter((r) => r.id === c.id).sort((a, b) => a.run - b.run);
    lines.push(row([c.id, c.category, c.critical ? 'YES' : 'no', runs.map((r) => (r.pass ? 'P' : 'F')).join(' '), c.pass ? 'PASS' : 'FAIL']));
    for (const r of runs) for (const message of r.failures) failures.push(`  ${c.id} run ${r.run}: ${clip(message)}`);
  }
  const out = [lines.join('\n')];
  if (failures.length > 0) out.push(`\nfailures:\n${failures.join('\n')}`);
  out.push(
    `\ncorpus tokens: ${report.corpusTokens} (${report.corpusTokensMethod}), RAG TODO at ~${RAG_TODO_TOKENS} (D14)`,
    `cost: $${report.costUsd.toFixed(4)} (chat + judge; a failed call, retried or not, counts at its worst-case price)${report.costComplete ? '' : `, cost incomplete: ${report.unpricedCalls} call(s) had unknown or non-final usage and are charged at their worst case; the report fails`}`,
  );
  const { cited, expected } = report.citationRate;
  out.push(
    `model: ${report.model} (${report.provider}), judge: ${report.judgeModel}`,
    // rounded down: 100% only when every answer that should cite did
    `citation rate: ${cited}/${expected} (${expected === 0 ? 'n/a: no case in this run must cite' : `${Math.floor((cited * 100) / expected)}%`})`,
  );
  if (report.partial) out.push(`SMOKE RUN: not valid for the release gate (${report.casesRun} of ${report.casesTotal} cases, ${report.repeats} run(s) each)`);
  if (report.aborted && report.abortReason !== undefined) out.push(`ABORTED: ${report.abortReason}`);
  out.push(`RESULT: ${report.pass ? 'PASSED' : 'FAILED'}`);
  return out.join('\n');
}

async function main(argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  const keys = resolveEvalKeys(process.env);
  const prices = configuredPrices(args.model);
  const clients = evalClients(keys);

  const all = loadCases(args.casesDir ?? caseDirsFor(args.source));
  let cases = all;
  if (args.only !== undefined) {
    const unknown = args.only.filter((id) => !all.some((c) => c.id === id));
    if (unknown.length > 0) throw new CliUsageError(`--only names unknown case id(s): ${unknown.join(', ')}`);
    cases = all.filter((c) => args.only!.includes(c.id));
  }
  assertGateRun(args, cases.length, all.length);
  const corpus = await loadSource(args.source, process.env);

  console.log(`eval: model ${args.model}, ${cases.length} case(s) x ${args.repeats} run(s), corpus ${corpus.contentHashOrFixture}, max cost $${args.maxCostUsd.toFixed(2)}`);

  const report = await runEvals({ clients, docs: corpus.docs, cases, model: args.model, prices, repeats: args.repeats, contentHashOrFixture: corpus.contentHashOrFixture, maxCostUsd: args.maxCostUsd, casesTotal: all.length });
  console.log(formatReport(report));
  if (args.jsonFile !== undefined) {
    writeFileSync(args.jsonFile, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`report written to ${args.jsonFile}`);
  }
  if (!report.pass) process.exitCode = 1;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
  guardEvalProcess();
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = error instanceof CliUsageError ? 2 : 1;
  });
}
