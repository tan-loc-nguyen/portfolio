// env:sync / env:check; prints names only, never values.
import { resolve } from 'node:path';
import { runCheck } from './check.ts';
import { describeFunctionEnv, FUNCTION_ENV_PATH, SyncError, syncFunctionEnv } from './sync.ts';

const USAGE = `usage:
  pnpm env:sync                      write ${FUNCTION_ENV_PATH} (function secrets only) from the root .env.local: for \`supabase functions serve\`
  pnpm env:sync --print function     show the path and the variable names that would be written (no values, no write)
  pnpm env:check [--template-only]   check .env.example against the code; also report old names and superseded files
  --root <dir>                       use another repo root`;

const NO_TARGET = `--target is gone: env:sync only writes the local file. Production values are no longer kept in files: \`npm run portfolio -- secrets\` sets them straight on GitHub, Vercel and the chat function. Delete .env.prod.local and supabase/functions/.env.prod if you still have them.`;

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
    else if (arg === '--target') {
      console.error(NO_TARGET);
      return 2;
    }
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
        console.log(`this is the LOCAL file (for \`supabase functions serve\`): NEVER upload it as secrets (\`npm run portfolio -- secrets\` sets production's)`);
        if (status !== 'in-sync') console.log('run `pnpm env:sync` first: the file is not in sync with .env.local');
        return 0;
      }
      const { path, names } = syncFunctionEnv(root);
      console.log(`wrote ${path} (mode 600) with: ${names.join(', ')}`);
      console.log(`this is the LOCAL file: never upload it as secrets (\`npm run portfolio -- secrets\` sets production's)`);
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
