// `pnpm env:sync [--print function]` and `pnpm env:check [--template-only]`. Plain Node (type stripping), no dependencies.
// Output carries variable NAMES only, never a value. `--root <dir>` points the tool at another checkout (used by the tests).
import { resolve } from 'node:path';
import { runCheck } from './check.ts';
import { describeFunctionEnv, FUNCTION_ENV_PATH, SyncError, syncFunctionEnv } from './sync.ts';

const USAGE = `usage:
  pnpm env:sync                      write ${FUNCTION_ENV_PATH} (function-runtime variables only) from the root .env.local
  pnpm env:sync --print function     show the path and the variable names that \`supabase secrets set --env-file\` would use (no values, no write)
  pnpm env:check [--template-only]   check .env.example against the code; also report old names and superseded files in .env.local
  --root <dir>                       use another repo root`;

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  let root = resolve(import.meta.dirname, '../../..');
  let templateOnly = false;
  let print: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--root') root = resolve(rest[++i] ?? '');
    else if (arg === '--template-only') templateOnly = true;
    else if (arg === '--print') print = rest[++i];
    else {
      console.error(`unknown argument: ${arg}\n${USAGE}`);
      return 2;
    }
  }

  if (command === 'check') {
    const { errors, warnings } = runCheck(root, { templateOnly });
    for (const message of warnings) console.warn(`warning: ${message}`);
    for (const message of errors) console.error(`error: ${message}`);
    if (errors.length > 0) {
      console.error(`env:check failed (${errors.length} problem${errors.length > 1 ? 's' : ''})`);
      return 1;
    }
    console.log(templateOnly ? 'env:check ok (.env.example matches the code)' : 'env:check ok');
    return 0;
  }

  if (command === 'sync') {
    try {
      if (print !== undefined) {
        if (print !== 'function') {
          console.error(`--print takes 'function'\n${USAGE}`);
          return 2;
        }
        const { path, names, status } = describeFunctionEnv(root);
        console.log(`${path} (${status})`);
        console.log(`variables: ${names.join(', ')}`);
        console.log(`upload with: pnpm supabase secrets set --env-file ${path}`);
        if (status !== 'in-sync') console.log('run `pnpm env:sync` first: the file is not in sync with .env.local');
        return 0;
      }
      const { path, names } = syncFunctionEnv(root);
      console.log(`wrote ${path} (mode 600) with: ${names.join(', ')}`);
      return 0;
    } catch (error) {
      if (error instanceof SyncError) {
        console.error(`env:sync: ${error.message}`);
        return 1;
      }
      throw error;
    }
  }

  console.error(USAGE);
  return 2;
}

process.exitCode = main(process.argv.slice(2));
