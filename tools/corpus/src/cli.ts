import { existsSync, realpathSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs as parseNodeArgs } from 'node:util';
import { LAYOUT, PERSONAL_HINT, checkContent, corpusDir } from '@portfolio/content-tools';
import { activateVersion } from './activate';
import { createSupabaseCorpusDb } from './db';
import { triggerDeployHook } from './deployHook';
import { exportCorpus } from './export';
import { checkFingerprint } from './fingerprint';
import { assessMaintenance, runMaintenance } from './maintenance';
import type { RecheckCommand } from './fingerprint';
import { assertImportAllowed, importCorpus } from './import';
import { RELEASE_COMMAND_URL, parseReleaseArgs } from './release';
import type { ReleaseArgs, ReleaseCommand } from './release';

const USAGE = `usage:
  pnpm corpus import [<dir>] [--note "text"]   (no <dir>: data/personal/corpus)
  pnpm corpus export <versionId> <outDir>
  pnpm corpus release <draftId> [--model <id>] [--max-cost <usd>]   (full eval; on pass: ready -> active -> deploy hook; needs ANTHROPIC_EVAL_API_KEY)
  pnpm corpus activate <versionId>   (also the rollback; re-runnable; then triggers VERCEL_DEPLOY_HOOK_URL if set)
  pnpm corpus recheck [--max-cost <usd>]   (after a prompt/tool/config/model change: full eval on the ACTIVE corpus; on pass records the new eval fingerprint; needs ANTHROPIC_EVAL_API_KEY)
  pnpm corpus maintenance   (the daily cron: purge old chats, settle stale reservations, report the active version; fails when none is active)
  pnpm corpus fingerprint-check   (free: exits 1 unless the active version has a passing eval for today's prompt, config and model; the deploy gate)`;

export class CliUsageError extends Error {
  constructor(problem: string) {
    super(`${problem}\n${USAGE}`);
    this.name = 'CliUsageError';
  }
}

export type Command =
  | { command: 'import'; dir: string | null; note: string }
  | { command: 'export'; versionId: string; outDir: string }
  | { command: 'activate'; versionId: string }
  | { command: 'recheck'; maxCostUsd: number | undefined }
  | { command: 'fingerprint-check' }
  | { command: 'maintenance' }
  | ReleaseArgs;

export function parseArgs(argv: string[]): Command {
  let parsed;
  try {
    parsed = parseNodeArgs({ args: argv, allowPositionals: true, strict: true, options: { note: { type: 'string' }, model: { type: 'string' }, 'max-cost': { type: 'string' } } });
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }
  const [command, ...rest] = parsed.positionals;
  const { note, model } = parsed.values;
  const maxCost = parsed.values['max-cost'];
  if (command !== 'release' && model !== undefined) throw new CliUsageError('--model only applies to release');
  if (command !== 'release' && command !== 'recheck' && maxCost !== undefined) throw new CliUsageError('--max-cost only applies to release and recheck');

  if (command === 'import') {
    if (rest.length > 1) throw new CliUsageError('import takes at most one <dir>');
    return { command, dir: rest[0] ?? null, note: note ?? '' };
  }
  if (command === 'export') {
    if (note !== undefined) throw new CliUsageError('--note only applies to import');
    if (rest.length !== 2) throw new CliUsageError('export takes <versionId> and <outDir>');
    return { command, versionId: rest[0] as string, outDir: rest[1] as string };
  }
  if (command === 'activate') {
    if (note !== undefined) throw new CliUsageError('--note only applies to import');
    if (rest.length !== 1) throw new CliUsageError('activate takes exactly one <versionId>');
    return { command, versionId: rest[0] as string };
  }
  if (command === 'release') {
    if (note !== undefined) throw new CliUsageError('--note only applies to import');
    try {
      return parseReleaseArgs(rest, { model, 'max-cost': maxCost });
    } catch (error) {
      throw new CliUsageError(error instanceof Error ? error.message : String(error));
    }
  }
  if (command === 'recheck') {
    if (note !== undefined) throw new CliUsageError('--note only applies to import');
    if (rest.length !== 0) throw new CliUsageError('recheck takes no arguments');
    return { command, maxCostUsd: parseMaxCost(maxCost) };
  }
  if (command === 'fingerprint-check' || command === 'maintenance') {
    if (note !== undefined) throw new CliUsageError('--note only applies to import');
    if (rest.length !== 0) throw new CliUsageError(`${command} takes no arguments`);
    return { command };
  }
  throw new CliUsageError(command === undefined ? 'missing command' : `unknown command '${command}'`);
}

function parseMaxCost(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(value) || value <= 0) throw new CliUsageError('--max-cost must be a positive number of dollars');
  return value;
}

/** The directory `import` reads: the one given, else the owner's data/personal/corpus, which must exist. */
export function resolveImportDir(dir: string | null, personal: string = corpusDir(LAYOUT.personal)): string {
  if (dir !== null) return dir;
  if (!existsSync(personal)) throw new Error(`no <dir> given and ${personal} does not exist. ${PERSONAL_HINT}`);
  return personal;
}

/** The release gate needs the owner's whole data set: corpus and eval cases (D17, D34). Throws with every problem and its fix. */
export function assertReleaseReady(layout: typeof LAYOUT = LAYOUT): void {
  const { errors } = checkContent(layout, { data: 'personal', release: true });
  if (errors.length > 0) throw new Error(`pnpm content:check --release failed (${errors.length} problem${errors.length === 1 ? '' : 's'}):\n${errors.map((e) => `  - ${e}`).join('\n')}`);
}

/** Reads the connection settings from the environment. Error messages name variables, never values. */
export function readConfig(env: NodeJS.ProcessEnv): { url: string; serviceRoleKey: string } {
  const url = env['SUPABASE_URL'];
  const serviceRoleKey = env['SUPABASE_SERVICE_ROLE_KEY'];
  const missing = [url ? '' : 'SUPABASE_URL', serviceRoleKey ? '' : 'SUPABASE_SERVICE_ROLE_KEY'].filter(Boolean);
  if (!url || !serviceRoleKey) throw new Error(`missing environment variable(s): ${missing.join(', ')}`);
  return { url, serviceRoleKey };
}

async function main(argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  if (args.command === 'release') assertReleaseReady();
  const importDir = args.command === 'import' ? resolveImportDir(args.dir) : '';
  const config = readConfig(process.env);
  const db = createSupabaseCorpusDb(config.url, config.serviceRoleKey);

  if (args.command === 'import') {
    const note = args.note || `imported from ${basename(resolve(importDir))}`;
    const { versionId, contentHash } = await importCorpus(importDir, db, note, (docs) =>
      assertImportAllowed(importDir, docs, config.url),
    );
    console.log(`imported ${importDir} as draft version ${versionId}\ncontent_hash ${contentHash}`);
  } else if (args.command === 'release') {
    // The evals live in @portfolio/evals, which depends on this package: it is loaded only here, by file location,
    // so there is no package cycle. It reads ANTHROPIC_EVAL_API_KEY and refuses before touching the database without it.
    if (!existsSync(fileURLToPath(RELEASE_COMMAND_URL))) {
      throw new Error('release needs the monorepo checkout: evals/src/release-command.ts not found');
    }
    const entry = (await import(RELEASE_COMMAND_URL.href)) as { releaseCommand: ReleaseCommand };
    const { pass } = await entry.releaseCommand({ args, db, hook: () => triggerDeployHook(), env: process.env });
    if (!pass) process.exitCode = 1;
  } else if (args.command === 'recheck') {
    if (!existsSync(fileURLToPath(RELEASE_COMMAND_URL))) {
      throw new Error('recheck needs the monorepo checkout: evals/src/release-command.ts not found');
    }
    const entry = (await import(RELEASE_COMMAND_URL.href)) as { recheckCommand: RecheckCommand };
    const { pass } = await entry.recheckCommand({ maxCostUsd: args.maxCostUsd, db, env: process.env });
    if (!pass) process.exitCode = 1;
  } else if (args.command === 'maintenance') {
    const result = await runMaintenance(config.url, config.serviceRoleKey);
    console.log(JSON.stringify(result));
    const { errors, warnings } = assessMaintenance(result);
    for (const w of warnings) console.log(`::warning::${w}`);
    for (const e of errors) console.log(`::error::${e}`);
    if (errors.length > 0) process.exitCode = 1;
  } else if (args.command === 'fingerprint-check') {
    const result = await checkFingerprint(db);
    console.log(result.ok ? 'eval fingerprint is current: the active version has a passing eval for this prompt, config and model' : `eval fingerprint check failed: ${result.reason}`);
    if (!result.ok) process.exitCode = 1;
  } else if (args.command === 'activate') {
    // The database decides whether this version may become active; the hook URL comes only from the environment.
    await activateVersion(args.versionId, db, () => triggerDeployHook());
    console.log(`activated version ${args.versionId}`);
  } else {
    await exportCorpus(args.versionId, db, args.outDir);
    console.log(`exported version ${args.versionId} to ${args.outDir}`);
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(realpathSync(entry)).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = error instanceof CliUsageError ? 2 : 1;
  });
}
