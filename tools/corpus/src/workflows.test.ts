// What the workflows and package.json run must work with how the CLI reads its database: from the env only in CI.
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = new URL('../../../', import.meta.url);
const workflows = new URL('.github/workflows/', root);

type Workflow = { jobs: Record<string, { env?: Record<string, string>; steps: Array<{ run?: string; env?: Record<string, string> }> }> };

const steps = readdirSync(workflows).flatMap((file) =>
  Object.values((parse(readFileSync(new URL(file, workflows), 'utf8')) as Workflow).jobs).flatMap((job) =>
    (job.steps ?? []).map((step) => ({ file, run: step.run ?? '', env: { ...job.env, ...step.env } })),
  ),
);
// a literal echo only prints text (a notice may name a command for the owner to run); any other line can run one
const runs = (script: string) => script.split('\n').filter((line) => !/^\s*echo\s+"[^"$`\\]*"\s*$/.test(line)).join('\n');
const corpusCommands = (script: string) => [...runs(script).matchAll(/pnpm corpus ([\w-]+)/g)].map((m) => m[1] as string);
const corpusSteps = steps.flatMap((step) => corpusCommands(step.run).map((command) => ({ ...step, command })));

describe('pnpm corpus in the workflows', () => {
  it('runs only the commands that read the env (every other one needs --target, which CI has no state for)', () => {
    expect(corpusSteps.filter((s) => s.command !== 'maintenance' && s.command !== 'active-version').map((s) => `${s.file}: ${s.command}`)).toEqual([]);
  });

  it.each([
    ['echo go && pnpm corpus import x', 'import'],
    ['echo "$(pnpm corpus publish)"', 'publish'],
    ['echo y | pnpm corpus activate <id>', 'activate'],
  ])('still sees a command that an echo line runs: %s', (line, command) => {
    expect(corpusCommands(`  ${line}`)).toEqual([command]);
  });

  it('does not count a command that a literal notice only names', () => {
    expect(corpusCommands('  echo "::notice::run pnpm corpus publish; skipped"')).toEqual([]);
  });

  it('gives each of them the database through the step env', () => {
    expect(corpusSteps.map((s) => s.command)).toContain('maintenance');
    for (const step of corpusSteps) expect(Object.keys(step.env)).toEqual(expect.arrayContaining(['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']));
  });

  it('no comment suggests a command CI no longer runs', () => {
    for (const file of readdirSync(workflows)) expect(readFileSync(new URL(file, workflows), 'utf8')).not.toContain('fingerprint-check');
  });
});

describe('the corpus script', () => {
  it('does not load .env.local into the process: a database must never come from that file', () => {
    const { scripts } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { scripts: Record<string, string> };
    expect(scripts['corpus']).toBe('node --import tsx tools/corpus/src/cli.ts');
  });
});
