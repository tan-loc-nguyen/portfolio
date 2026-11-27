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
const runs = (script: string) =>
  script
    .replaceAll(/\\\r?\n/g, ' ') // a line continued with a backslash is one command
    .split('\n')
    .filter((line) => !/^\s*echo\s+"[^"$`\\]*"\s*$/.test(line))
    .join('\n');
// pnpm or npm, with its own flags and `run`, then `corpus`, an optional `--`, and the command
const corpusCommands = (script: string) => [...runs(script).matchAll(/\b(?:pnpm|npm)(?:\s+(?:-\S+|run))*\s+corpus(?:\s+--)?\s+([\w-]+)/g)].map((m) => m[1] as string);
const corpusSteps = steps.flatMap((step) => corpusCommands(step.run).map((command) => ({ ...step, command })));

describe('pnpm corpus in the workflows', () => {
  it('runs only the commands that read the env (every other one needs --target, which CI has no state for)', () => {
    expect(corpusSteps.filter((s) => s.command !== 'maintenance' && s.command !== 'active-version').map((s) => `${s.file}: ${s.command}`)).toEqual([]);
  });

  it.each([
    ['echo go && pnpm corpus import x', 'import'],
    ['echo "$(pnpm corpus publish)"', 'publish'],
    ['echo y | pnpm corpus activate <id>', 'activate'],
    ['pnpm -s corpus import x', 'import'],
    ['pnpm --silent corpus publish', 'publish'],
    ['pnpm run corpus activate <id>', 'activate'],
    ['pnpm run corpus -- release <id>', 'release'],
    ['npm run corpus -- recheck', 'recheck'],
    ['pnpm corpus \\\n    import x', 'import'],
    ['pnpm \\\n  corpus \\\n  --  \\\n  publish', 'publish'],
  ])('sees the command however it is written (echo, flags, run, npm, a continued line): %s', (line, command) => {
    expect(corpusCommands(`  ${line}`)).toEqual([command]);
  });

  it('sees nothing in a script that never runs the tool, and counts each command of a multi-line script', () => {
    expect(corpusCommands('  pnpm test\n  pnpm run build\n  echo corpus import')).toEqual([]);
    expect(corpusCommands('  pnpm corpus maintenance\n  pnpm -s corpus \\\n    import x')).toEqual(['maintenance', 'import']);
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

describe('ci.yml', () => {
  type Job = { 'runs-on': string; env?: Record<string, string>; steps: Array<{ run?: string; uses?: string }> };
  const { jobs } = parse(readFileSync(new URL('ci.yml', workflows), 'utf8')) as { jobs: Record<string, Job> };
  const commands = (job: Job | undefined) => (job?.steps ?? []).flatMap((s) => (s.run === undefined ? [] : [s.run]));

  it('runs pnpm test on Windows, with the same setup as the other jobs', () => {
    expect(jobs['windows']?.['runs-on']).toBe('windows-latest');
    // plus the npx call a forker's `npm run setup` starts with, kept in step with package.json
    const { scripts } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { scripts: Record<string, string> };
    expect(commands(jobs['windows'])).toEqual([`${scripts['setup']?.split(' install && ')[0]} --version`, 'pnpm test']);
    expect(jobs['windows']?.steps.map((s) => s.uses)).toContain('./.github/actions/setup');
    expect(jobs['windows']?.env).toEqual(jobs['checks']?.env);
  });

  // without this job a test that reads the committed model.yaml or config.toml would only turn a fork's CI red
  it("runs the suite as a fork with another provider, model and local project would", () => {
    expect(commands(jobs['forker'])).toEqual(['node --import tsx tools/cli/src/forkerConfig.ts', 'pnpm test']);
    expect(jobs['forker']?.steps.map((s) => s.uses)).toContain('./.github/actions/setup');
    expect(jobs['forker']?.env).toEqual(jobs['checks']?.env);
  });

  it('checks the database on Linux, where the runner has Docker', () => {
    expect(jobs['database']?.['runs-on']).toBe('ubuntu-latest');
    expect(commands(jobs['database'])).toEqual(['pnpm db:start', 'pnpm db:reset', 'pnpm db:test', 'pnpm test:integration']);
  });
});
