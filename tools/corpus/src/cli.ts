import { existsSync, realpathSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs as parseNodeArgs } from 'node:util';
import { activateVersion } from './activate';
import { createSupabaseCorpusDb } from './db';
import { triggerDeployHook } from './deployHook';
import { exportCorpus } from './export';
import { assertImportAllowed, importCorpus } from './import';
import { RELEASE_COMMAND_URL, parseReleaseArgs } from './release';
import type { ReleaseArgs, ReleaseCommand } from './release';

const USAGE = `usage:
  pnpm corpus import <dir> [--note "text"]
  pnpm corpus export <versionId> <outDir>
  pnpm corpus release <draftId> [--model <id>] [--max-cost <usd>]   (full eval; on pass: ready -> active -> deploy hook; needs ANTHROPIC_EVAL_API_KEY)
  pnpm corpus activate <versionId>   (also the rollback; re-runnable; then triggers VERCEL_DEPLOY_HOOK_URL if set)`;

export class CliUsageError extends Error {
  constructor(problem: string) {
    super(`${problem}\n${USAGE}`);
    this.name = 'CliUsageError';
  }
}

export type Command =
  | { command: 'import'; dir: string; note: string }
  | { command: 'export'; versionId: string; outDir: string }
  | { command: 'activate'; versionId: string }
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
  if (command !== 'release' && (model !== undefined || maxCost !== undefined)) throw new CliUsageError('--model and --max-cost only apply to release');

  if (command === 'import') {
    if (rest.length !== 1) throw new CliUsageError('import takes exactly one <dir>');
    return { command, dir: rest[0] as string, note: note ?? '' };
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
  throw new CliUsageError(command === undefined ? 'missing command' : `unknown command '${command}'`);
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
  const config = readConfig(process.env);
  const db = createSupabaseCorpusDb(config.url, config.serviceRoleKey);

  if (args.command === 'import') {
    const note = args.note || `imported from ${basename(resolve(args.dir))}`;
    const { versionId, contentHash } = await importCorpus(args.dir, db, note, (docs) =>
      assertImportAllowed(args.dir, docs, config.url),
    );
    console.log(`imported ${args.dir} as draft version ${versionId}\ncontent_hash ${contentHash}`);
  } else if (args.command === 'release') {
    // The evals live in @portfolio/evals, which depends on this package: it is loaded only here, by file location,
    // so there is no package cycle. It reads ANTHROPIC_EVAL_API_KEY and refuses before touching the database without it.
    if (!existsSync(fileURLToPath(RELEASE_COMMAND_URL))) {
      throw new Error('release needs the monorepo checkout: evals/src/release-command.ts not found');
    }
    const entry = (await import(RELEASE_COMMAND_URL.href)) as { releaseCommand: ReleaseCommand };
    const { pass } = await entry.releaseCommand({ args, db, hook: () => triggerDeployHook(), env: process.env });
    if (!pass) process.exitCode = 1;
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
