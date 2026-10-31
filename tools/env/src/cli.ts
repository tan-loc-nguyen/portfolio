// env:sync / env:check; prints names only, never values.
import { resolve } from 'node:path';
import { runCheck } from './check.ts';
import { describeFunctionEnv, SyncError, syncFunctionEnv, TARGETS, type Target } from './sync.ts';

const USAGE = `usage:
  pnpm env:sync                      write ${TARGETS.local.out} (function-runtime variables only) from the root ${TARGETS.local.source}: for \`supabase functions serve\`
  pnpm env:sync --target prod        write ${TARGETS.prod.out} from the root ${TARGETS.prod.source} (production values), after refusing local-looking ones: for \`supabase secrets set --env-file\`
  pnpm env:sync --print function     show the path and the variable names that would be written (no values, no write); combine with --target
  pnpm env:check [--template-only]   check .env.example against the code; also report old names and superseded files in .env.local
  --root <dir>                       use another repo root`;

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  let root = resolve(import.meta.dirname, '../../..');
  let templateOnly = false;
  let print: string | undefined;
  let target: Target = 'local';
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--root') root = resolve(rest[++i] ?? '');
    else if (arg === '--template-only') templateOnly = true;
    else if (arg === '--print') print = rest[++i];
    else if (arg === '--target') {
      const value = rest[++i];
      if (value !== 'local' && value !== 'prod') {
        console.error(`--target takes 'local' or 'prod'\n${USAGE}`);
        return 2;
      }
      target = value;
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
        const { path, names, status } = describeFunctionEnv(root, target);
        console.log(`${path} (${status})`);
        console.log(`variables: ${names.join(', ')}`);
        if (target === 'prod') console.log(`upload with: pnpm supabase secrets set --env-file ${path}`);
        else console.log(`this is the LOCAL file (for \`supabase functions serve\`): NEVER upload it as secrets, use \`pnpm env:sync --target prod\``);
        if (status !== 'in-sync') console.log(`run \`pnpm env:sync${target === 'prod' ? ' --target prod' : ''}\` first: the file is not in sync with ${TARGETS[target].source}`);
        return 0;
      }
      const { path, names } = syncFunctionEnv(root, target);
      console.log(`wrote ${path} (mode 600) with: ${names.join(', ')}`);
      if (target === 'prod') console.log(`upload with: pnpm supabase secrets set --env-file ${path}`);
      else console.log(`this is the LOCAL file: never upload it as secrets (production uses \`pnpm env:sync --target prod\`)`);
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
