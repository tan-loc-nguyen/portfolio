import { describe, expect, it } from 'vitest';
import { portfolioCommand, SETUP_COMMAND, toolCommand } from './commands';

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
