// setup.sh, setup.ps1 and the root `setup` script: what a forker runs before anything is installed.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../../..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

describe('the root package scripts', () => {
  const pkg = JSON.parse(read('package.json')) as { packageManager: string; scripts: Record<string, string> };

  it('setup script pnpm version equals packageManager', () => {
    const pinned = pkg.packageManager;
    expect(pinned).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
    // npm 12 skips install scripts unless allowed, and pnpm's puts its binary in place
    const npx = `npx --yes --allow-scripts=pnpm ${pinned}`;
    expect(pkg.scripts['setup']).toBe(`${npx} install && ${npx} portfolio`);
  });

  // pnpm's update notice suggests a curl-to-sh install, which this repo never tells anyone to run
  it('pnpm does not show its update notice', () => {
    expect(read('pnpm-workspace.yaml')).toMatch(/^updateNotifier: false$/m);
  });

  it('portfolio runs a file that exists', () => {
    const entry = pkg.scripts['portfolio']?.split(' ').at(-1) ?? '';
    expect(entry).toMatch(/^tools\/cli\/.+\.ts$/);
    expect(existsSync(join(ROOT, entry))).toBe(true);
  });
});

describe('the bootstrap scripts', () => {
  it.each(['setup.sh', 'setup.ps1'])('%s never downloads anything itself, so nothing can be piped into a shell', (path) => {
    expect(read(path)).not.toMatch(/\b(curl|wget|irm|iwr|iex|Invoke-WebRequest|Invoke-RestMethod|Invoke-Expression|DownloadString)\b/i);
  });

  // brackets in a folder name are wildcards without -LiteralPath, and npm would run somewhere else
  it('setup.ps1 enters its own folder literally, or stops', () => {
    expect(read('setup.ps1')).toContain('Push-Location -LiteralPath $PSScriptRoot -ErrorAction Stop');
  });

  it.each(['setup.sh', 'setup.ps1'])('%s tells a node that does not run apart from an old one', (path) => {
    expect(read(path)).toContain('installed but does not run');
  });

  // Windows PowerShell 5.1 reads a file without a BOM as ANSI
  it('setup.ps1 is plain ASCII', () => {
    expect(read('setup.ps1')).toMatch(/^[\t\n\x20-\x7e]*$/);
  });
});

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const GOOD = { node: 'echo v26.13.0', git: 'echo "git version 2.50.1"', npm: '', npx: '', brew: '', uname: 'echo Darwin' };
const without = (...names: Array<keyof typeof GOOD>): Record<string, string> => Object.fromEntries(Object.entries(GOOD).filter(([tool]) => !(names as string[]).includes(tool)));
const SETUP_SH = join(ROOT, 'setup.sh');

/** Runs `command` with fake tools on a PATH that holds nothing else, so no real node, brew or npm can run. */
function withFakes(tools: Record<string, string>, command: [string, ...string[]], input = '') {
  const bin = mkdtempSync(join(tmpdir(), 'setup sh '));
  dirs.push(bin);
  const log = join(bin, 'calls.log');
  symlinkSync('/usr/bin/dirname', join(bin, 'dirname'));
  for (const [name, body] of Object.entries(tools)) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "$CALLS"\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const [file, ...args] = command;
  const result = spawnSync(file, args, { env: { PATH: bin, CALLS: log }, input, encoding: 'utf8', cwd: tmpdir(), timeout: 30_000 });
  const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  return { code: result.status, out: `${result.stdout}${result.stderr}`, calls, acted: calls.filter((call) => /^(npm|npx|brew) /.test(call)) };
}

describe.skipIf(process.platform === 'win32')('setup.sh', () => {
  const setup = (tools: Record<string, string>, args: string[] = [], input = '') => withFakes(tools, ['/bin/sh', SETUP_SH, ...args], input);

  it('runs npm run setup when node and git are there', () => {
    const result = setup(GOOD);
    expect(result.code).toBe(0);
    expect(result.acted).toEqual(['npm run setup']);
  });

  it('--check-only passes without installing or launching', () => {
    const result = setup(GOOD, ['--check-only']);
    expect(result.code).toBe(0);
    expect(result.acted).toEqual([]);
  });

  it.each([
    ['--check-only', ['--check-only']],
    ['a piped y', []],
  ])('never installs a missing node (%s, no terminal)', (_name, args) => {
    const result = setup(without('node'), args, 'y\n');
    expect(result.code).toBe(1);
    expect(result.out).toContain('brew install node');
    expect(result.acted).toEqual([]);
  });

  it('without Homebrew gives the download link', () => {
    const result = setup(without('node', 'brew'), ['--check-only']);
    expect(result.out).toContain('https://nodejs.org/en/download');
    expect(result.out).not.toContain('brew install node');
  });

  it('on Linux gives links and no command to run', () => {
    const result = setup({ ...without('node'), uname: 'echo Linux' });
    expect(result.code).toBe(1);
    expect(result.out).toContain('https://github.com/nodesource/distributions');
    expect(result.acted).toEqual([]);
  });

  it('stops on node 24', () => {
    const result = setup({ ...GOOD, node: 'echo v24.11.1' });
    expect(result.code).toBe(1);
    expect(result.out).toMatch(/too old.*v24\.11\.1/);
    expect(result.acted).toEqual([]);
  });

  it.each([
    ['fails', 'exit 1'],
    ['prints nothing', ''],
    ['prints a version and fails', 'echo v26.13.0; exit 1'],
  ])('a node that %s is installed but does not run, not too old', (_name, node) => {
    const result = setup({ ...GOOD, node });
    expect(result.code).toBe(1);
    expect(result.out).toContain('installed but does not run');
    expect(result.out).not.toMatch(/too old|ok: node/);
    expect(result.acted).toEqual([]);
  });

  it.each([
    ['Darwin', true],
    ['Linux', false],
  ])('a git that does not run is broken, not missing (%s)', (os, mac) => {
    const result = setup({ ...GOOD, git: 'exit 1', uname: `echo ${os}` });
    expect(result.code).toBe(1);
    expect(result.out).toContain('broken: git is installed but does not run');
    expect(result.out).not.toContain('missing: git');
    expect(result.out.includes('xcode-select --install')).toBe(mac);
    expect(result.acted).toEqual([]);
  });

  it.each(['git', 'npm', 'npx'] as const)('stops when %s is missing', (name) => {
    const result = setup(without(name));
    expect(result.code).toBe(1);
    expect(result.out).toContain(`missing: ${name}`);
    expect(result.acted).toEqual([]);
  });

  it('an unknown flag does nothing', () => {
    const result = setup(GOOD, ['--checkonly']);
    expect(result.code).toBe(2);
    expect(result.calls).toEqual([]);
  });
});

// a piped stdin is refused before any answer is read, so the answer check needs a real terminal; the helper needs Python 3.9+
const python = process.platform === 'win32' ? '' : (spawnSync('python3', ['-c', 'import sys; print(sys.executable if sys.version_info >= (3, 9) else "")'], { encoding: 'utf8' }).stdout ?? '').trim();

// locally the terminal tests skip without it; in CI a skip would hide that they never ran
it.runIf(process.platform !== 'win32' && !!process.env['CI'])('in CI, python3 3.9 or newer is there, so the terminal tests run', () => {
  expect(python).not.toBe('');
});

describe.skipIf(python === '')('setup.sh at a terminal (needs python3 3.9 or newer)', () => {
  const HELPER = join(import.meta.dirname, 'on-a-terminal.py');
  const typing = (keys: string, args: string[] = []) => withFakes(without('node'), [python, '-I', HELPER, keys, '/bin/sh', SETUP_SH, ...args]);

  it('y runs the install command', () => {
    const result = typing('y\n');
    expect(result.out).toContain('Run "brew install node" now? [y/N] ');
    expect(result.acted).toEqual(['brew install node']);
  });

  it.each([
    ['Y', 'Y\n'],
    ['yes', 'yes\n'],
    ['n', 'n\n'],
    ['an empty answer', '\n'],
    ['Ctrl-D', '\x04'],
  ])('%s installs nothing', (_name, keys) => {
    const result = typing(keys);
    expect(result.out).toContain('[y/N] ');
    expect(result.out).toContain('Nothing was installed.');
    expect(result.code).toBe(1);
    expect(result.acted).toEqual([]);
  });

  it('--check-only never prompts', () => {
    const result = typing('y\n', ['--check-only']);
    expect(result.out).toContain('brew install node');
    expect(result.out).not.toContain('[y/N]');
    expect(result.code).toBe(1);
    expect(result.acted).toEqual([]);
  });
});

// the Windows CI job is where these run; both PowerShells ship on its image
describe.runIf(process.platform === 'win32')('setup.ps1', () => {
  it.for(['powershell', 'pwsh'])('%s -CheckOnly passes without launching', { timeout: 60_000 }, (shell, { skip }) => {
    const result = spawnSync(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(ROOT, 'setup.ps1'), '-CheckOnly'], { encoding: 'utf8' });
    // a forker's own Windows may have only Windows PowerShell
    skip((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Nothing was installed or started.');
  });

  it('runs npm in its own folder, even with brackets in the path', { timeout: 60_000 }, () => {
    const base = mkdtempSync(join(tmpdir(), 'setup ps1 '));
    const fork = join(base, 'my [fork]');
    mkdirSync(fork);
    copyFileSync(join(ROOT, 'setup.ps1'), join(fork, 'setup.ps1'));
    // a stand-in setup script that only leaves a marker
    writeFileSync(join(fork, 'package.json'), JSON.stringify({ scripts: { setup: 'node -e "require(\'fs\').writeFileSync(\'ran\', \'\')"' } }));
    const result = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(fork, 'setup.ps1')], { cwd: base, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(existsSync(join(fork, 'ran'))).toBe(true);
    rmSync(base, { recursive: true, force: true });
  });
});
