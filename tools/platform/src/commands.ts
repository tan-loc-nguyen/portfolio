// The commands a forker is told to type, in one place. After setup.sh there is no pnpm on PATH (it ran through npx) and
// Node 26 ships no corepack, so these use npm and npx, which setup.sh checks for.
import type { CliTool } from './run';

/** Installs the project's dependencies, then starts the wizard. */
export const SETUP_COMMAND = 'npm run setup';

export const portfolioCommand = (...args: string[]): string => ['npm run portfolio', ...(args.length > 0 ? ['--', ...args] : [])].join(' ');

/** supabase and vercel live in the project, not on PATH; `--no` stops npx downloading another version. */
export const toolCommand = (tool: CliTool, ...args: string[]): string => [...(tool === 'gh' ? ['gh'] : ['npx --no --', tool]), ...args].join(' ');

/** The corpus and content tools say `pnpm …`, which a forker cannot type: the same command in the forms above. */
export const forForker = (text: string): string =>
  text
    .replace(/\bpnpm (supabase|vercel)\b/g, 'npx --no -- $1')
    // npm needs `--` before a script's arguments
    .replace(/\bpnpm (corpus|portfolio|content:check)(?= [-<a-z0-9])/g, 'npm run $1 --')
    .replace(/\bpnpm (corpus|portfolio|content:check|db:[\w-]+)/g, 'npm run $1');
