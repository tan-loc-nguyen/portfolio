// Spec 7.4: Deploy's step order, what each step may see, and what its shell scripts do. Nothing here contacts GitHub or Vercel.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = resolve(import.meta.dirname, '../../..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

type Step = { name?: string; id?: string; if?: string; run?: string; uses?: string; env?: Record<string, string> };
type Job = { if?: string; needs?: string; env?: Record<string, string>; steps: Step[] };
const workflow = parse(read('.github/workflows/deploy.yml')) as { env?: unknown; jobs: { gate: Job; supabase: Job } };
const { gate, supabase: deploy } = workflow.jobs;
const allSteps = Object.values(workflow.jobs as Record<string, Job>).flatMap((job) => job.steps);

/** The one step of the deploy job whose script holds `text`. */
function step(text: string): Step {
  const found = deploy.steps.filter((s) => s.run?.includes(text));
  expect(found, `steps running "${text}"`).toHaveLength(1);
  return found[0] as Step;
}

const ORDER = [
  'supabase db push',
  'supabase functions deploy chat',
  'pnpm corpus active-version',
  'pnpm vercel pull --yes --environment=production',
  'pnpm vercel build --prod',
  'pnpm vercel deploy --prebuilt --prod',
  'https://not-allowed.invalid',
  'access-control-allow-origin: $SITE_URL',
];
const SITE_STEPS = ORDER.slice(3, 6);

describe('deploy.yml', () => {
  it('runs the steps in order', () => {
    const at = ORDER.map((text) => deploy.steps.indexOf(step(text)));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(new Set(at).size).toBe(ORDER.length);
    expect(deploy.steps.indexOf(step('pnpm content:build'))).toBeLessThan(at[0] as number);
  });

  it('no step runs fingerprint-check', () => {
    for (const s of allSteps) expect(s.run ?? '').not.toContain('fingerprint-check');
  });

  it('skips only the site steps when there is no active corpus', () => {
    expect(step('pnpm corpus active-version').id).toBe('corpus');
    for (const text of SITE_STEPS) expect(step(text).if, text).toBe("steps.corpus.outputs.active == 'true'");
    for (const text of ORDER.filter((t) => !SITE_STEPS.includes(t) && !t.includes('$SITE_URL'))) expect(step(text).if, text).toBeUndefined();
  });

  it('never deploys when CI was red', () => {
    expect(gate.if).toBe(
      "github.event_name == 'workflow_dispatch' || (github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push' && github.event.workflow_run.head_sha == github.sha)",
    );
    expect(deploy.needs).toBe('gate');
    expect(deploy.if).toBe("needs.gate.outputs.enabled == 'true'");
    // a status function would let a step run after an earlier one failed
    for (const s of allSteps) expect(s.if ?? '').not.toMatch(/always\(|failure\(|cancelled\(/);
  });

  it('gives each secret only to the steps that use it', () => {
    expect(workflow.env).toBeUndefined();
    expect(deploy.env).toBeUndefined();
    const holders = (secret: string) => deploy.steps.filter((s) => Object.values(s.env ?? {}).includes(`\${{ secrets.${secret} }}`));
    const steps = (...texts: string[]) => texts.map(step);
    const vercel = steps(...SITE_STEPS);
    expect(holders('SUPABASE_ACCESS_TOKEN')).toEqual(steps('supabase db push', 'supabase functions deploy chat'));
    expect(holders('SUPABASE_DB_PASSWORD')).toEqual(steps('supabase db push'));
    expect(holders('SUPABASE_SERVICE_ROLE_KEY')).toEqual(steps('pnpm corpus active-version', 'pnpm vercel build --prod'));
    for (const name of ['VERCEL_ORG_ID', 'VERCEL_PROJECT_ID']) expect(holders(name), name).toEqual(vercel);
    // a classic token reaches the whole account, so the step that runs the repo's own build never sees it
    expect(holders('VERCEL_TOKEN')).toEqual(steps('pnpm vercel pull --yes --environment=production', 'pnpm vercel deploy --prebuilt --prod'));
  });

  it('the site build is marked as a deploy build, so it reads the live corpus and never the example', () => {
    expect(step('pnpm vercel build --prod').env?.['VERCEL']).toBe('1');
  });

  it('keeps the masks, prints no secret and builds no script from an expression', () => {
    const migrate = step('supabase db push').run as string;
    expect(migrate).toContain('echo "::add-mask::${pass}"');
    expect(migrate).toContain('echo "::add-mask::${url}"');
    for (const s of allSteps) {
      expect(s.run ?? '').not.toContain('${{');
      for (const line of (s.run ?? '').split('\n').filter((l) => /\becho\b/.test(l) && !l.includes('::add-mask::'))) {
        expect(line).not.toMatch(/\$\{?(SUPABASE_(ACCESS_TOKEN|DB_PASSWORD|SERVICE_ROLE_KEY|URL|PROJECT_REF)|VERCEL_|pass\b|url\b)/);
      }
      expect(s.run ?? '').not.toMatch(/\bset -x\b|--token\b|printenv/);
    }
  });
});

// The scripts run on ubuntu-latest, so a Windows checkout has nothing to prove here.
describe.skipIf(process.platform === 'win32')('deploy.yml scripts', () => {
  /** Runs a step's script the way the runner does (`bash -e`), with shell functions standing in for the tools. */
  function run(script: string, env: Record<string, string> = {}, fakes = '', cwd = mkdtempSync(join(tmpdir(), 'deploy-yml-'))) {
    const output = join(cwd, 'github-output');
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-e', '-c', `${fakes}\n${script}`], { cwd, env: { PATH: process.env['PATH'], GITHUB_OUTPUT: output, ...env }, encoding: 'utf8' });
    return { status: result.status, log: `${result.stdout}${result.stderr}`, output: readFileSync(output, 'utf8').trim(), cwd };
  }

  const gateScript = gate.steps[0]?.run as string;
  const gateNames = Object.keys(gate.steps[0]?.env ?? {});
  const allSet = Object.fromEntries(gateNames.map((name) => [name, `value-of-${name}`]));

  it('the gate checks every secret and variable the deploy needs', () => {
    expect([...gateNames].sort()).toEqual([
      'SUPABASE_ACCESS_TOKEN', 'SUPABASE_DB_PASSWORD', 'SUPABASE_POOLER_HOST', 'SUPABASE_PROJECT_REF', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_URL',
      'VERCEL_ORG_ID', 'VERCEL_PROJECT_ID', 'VERCEL_TOKEN',
    ]);
    const result = run(gateScript, allSet);
    expect(result).toMatchObject({ status: 0, output: 'enabled=true', log: '' });
  });

  it.each([
    [['VERCEL_TOKEN'], 'secret VERCEL_TOKEN'],
    [['VERCEL_ORG_ID', 'VERCEL_PROJECT_ID'], 'secret VERCEL_ORG_ID, secret VERCEL_PROJECT_ID'],
    [['SUPABASE_URL', 'SUPABASE_POOLER_HOST'], 'secret SUPABASE_URL, variable SUPABASE_POOLER_HOST'],
  ])('the gate names exactly what is missing (%j)', (unset, named) => {
    const result = run(gateScript, { ...allSet, ...Object.fromEntries(unset.map((name) => [name, ''])) });
    expect(result).toMatchObject({ status: 0, output: 'enabled=false' });
    expect(result.log).toBe(`::notice::Deploy skipped, missing in the production environment: ${named} (see guides/deploying.md#cicd-github-actions).\n`);
  });

  // the pre-hook prints before the CLI does, so only the exit code may decide
  const pnpmExits = (code: number) => `pnpm() { echo 'content:build: up to date'; echo 'no active corpus version'; return ${code}; }`;
  const corpusScript = () => step('pnpm corpus active-version').run as string;
  // a forker has no pnpm on PATH, and publish needs both flags
  const NOTICE = '::notice::no active corpus: run npm run corpus -- publish --target prod --evals <all|none|pick>; the site build was skipped';

  it('exit 0 builds the site', () => {
    const result = run(corpusScript(), {}, pnpmExits(0));
    expect(result).toMatchObject({ status: 0, output: 'active=true' });
    expect(result.log).not.toContain('::notice::');
  });

  it('exit 3 skips the site with a notice and stays green', () => {
    const result = run(corpusScript(), {}, pnpmExits(3));
    expect(result).toMatchObject({ status: 0, output: 'active=false' });
    expect(result.log).toContain(NOTICE);
  });

  it.each([1, 2, 127])('exit %i fails the job', (code) => {
    const result = run(corpusScript(), {}, pnpmExits(code));
    expect(result).toMatchObject({ status: code, output: '' });
    expect(result.log).not.toContain(NOTICE);
  });

  it('the site build drops the pulled Supabase lines, so only the step env feeds them', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'deploy-yml-'));
    mkdirSync(join(cwd, '.vercel'));
    const pulled = join(cwd, '.vercel/.env.production.local');
    writeFileSync(pulled, '# Created by Vercel CLI\nSITE_URL="https://web.example"\nSUPABASE_SERVICE_ROLE_KEY="[SENSITIVE]"\nSUPABASE_URL=""\nSUPABASE_URL_OTHER="kept"\n');
    const result = run(step('pnpm vercel build --prod').run as string, {}, 'pnpm() { cat .vercel/.env.production.local; echo "ran: $*"; }', cwd);
    expect(result.status).toBe(0);
    const kept = '# Created by Vercel CLI\nSITE_URL="https://web.example"\nSUPABASE_URL_OTHER="kept"\n';
    expect(result.log).toBe(`${kept}ran: vercel build --prod\n`);
    expect(readdirSync(join(cwd, '.vercel'))).toEqual(['.env.production.local']);
  });

  it('the site build fails when vercel pull left no env file where it is expected', () => {
    const result = run(step('pnpm vercel build --prod').run as string, {}, 'pnpm() { echo "ran: $*"; }');
    expect(result.status).not.toBe(0);
    expect(result.log).not.toContain('ran:');
  });

  const HINT = 'function secrets missing or invalid: run npm run portfolio -- secrets';
  const smoke = (status: string) => run(step('https://not-allowed.invalid').run as string, { SUPABASE_URL: 'https://example.invalid' }, `curl() { printf ${status}; }`);

  it('a 503 from the smoke test names the fix and fails', () => {
    const result = smoke('503');
    expect(result.status).not.toBe(0);
    expect(result.log).toContain(HINT);
    expect(result.log).toMatch(/content\/assistant\/model\.yaml on main.*another provider/);
  });

  it.each([['403', 0], ['500', 1]])('HTTP %s exits %i without the hint', (status, code) => {
    const result = smoke(status);
    expect(result.status).toBe(code);
    expect(result.log).not.toContain(HINT);
  });
});

describe('Vercel config', () => {
  it('vercel.json turns the Git deploys off and carries the build settings', () => {
    expect(JSON.parse(read('vercel.json'))).toEqual({
      git: { deploymentEnabled: false },
      installCommand: 'pnpm install --frozen-lockfile',
      buildCommand: 'pnpm content:build && pnpm -F @portfolio/web build',
      outputDirectory: 'apps/web/build/client',
      framework: null,
    });
  });

  it('.vercel/ (pulled env files and build output) is git-ignored', () => {
    expect(read('.gitignore').split(/\r?\n/)).toContain('.vercel/');
  });
});
