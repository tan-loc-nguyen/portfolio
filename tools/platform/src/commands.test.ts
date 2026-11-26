import { describe, expect, it } from 'vitest';
import { forForker, portfolioCommand, SETUP_COMMAND, toolCommand } from './commands';

describe('the commands a forker is told to type', () => {
  // after setup.sh there is no pnpm on PATH (it ran through npx), and Node 26 ships no corepack
  it('go through npm and npx', () => {
    expect(SETUP_COMMAND).toBe('npm run setup');
    expect(portfolioCommand()).toBe('npm run portfolio');
    expect(portfolioCommand('github', '--yes')).toBe('npm run portfolio -- github --yes');
  });

  it('reach the project’s own CLIs without downloading another version, and gh from PATH', () => {
    expect(toolCommand('supabase', 'login')).toBe('npx --no -- supabase login');
    expect(toolCommand('vercel', 'login')).toBe('npx --no -- vercel login');
    expect(toolCommand('gh', 'auth', 'login')).toBe('gh auth login');
  });
});

// the corpus and content tools print pnpm commands, which a forker cannot type
describe('forForker', () => {
  it.each([
    ['run `pnpm corpus activate v1 --target prod` to retry', 'run `npm run corpus -- activate v1 --target prod` to retry'],
    ['the whole of `pnpm corpus` needs it', 'the whole of `npm run corpus` needs it'],
    ['run `pnpm portfolio supabase`', 'run `npm run portfolio -- supabase`'],
    ['pnpm content:check --release failed (1 problem):', 'npm run content:check -- --release failed (1 problem):'],
    ['`pnpm content:check` lists them', '`npm run content:check` lists them'],
    ['run `pnpm db:start` first, or `pnpm db:reset`', 'run `npm run db:start` first, or `npm run db:reset`'],
    ['(is `pnpm vercel login` done?) then `pnpm supabase login`', '(is `npx --no -- vercel login` done?) then `npx --no -- supabase login`'],
    ['pnpm-workspace.yaml and pnpm test stay', 'pnpm-workspace.yaml and pnpm test stay'],
  ])('%s', (said, typed) => {
    expect(forForker(said)).toBe(typed);
  });
});
