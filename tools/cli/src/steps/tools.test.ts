import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IncompleteError, MissingFlagError } from '../step';
import { fakeContext, removeTempRoots, type FakeOptions } from '../testkit';
import { checkTools, describeTool, probeVersion, toolsStep, type Probe, type ToolName } from './tools';

const ALL: Record<ToolName, string> = {
  node: 'v26.13.0\n',
  git: 'git version 2.47.0.windows.1\n',
  gh: 'gh version 2.104.0 (2026-08-01)\nhttps://github.com/cli/cli/releases/tag/v2.104.0\n',
  docker: 'Docker version 28.4.0, build d8eb465\n',
};
const check = (os: NodeJS.Platform, versions: Partial<Record<ToolName, string | false>>) => checkTools(os, (name) => versions[name] ?? null);
const one = (os: NodeJS.Platform, versions: Partial<Record<ToolName, string | false>>, name: ToolName) => check(os, versions).find((report) => report.name === name);

describe('checkTools', () => {
  it('reports each tool with its version and nothing to install', () => {
    expect(check('darwin', ALL)).toEqual([
      { name: 'node', found: true, version: '26.13.0' },
      { name: 'git', found: true, version: '2.47.0' },
      { name: 'gh', found: true, version: '2.104.0' },
      { name: 'docker', found: true, version: '28.4.0' },
    ]);
  });

  it('node 24 is reported too old', () => {
    expect(one('darwin', { ...ALL, node: 'v24.11.1\n' }, 'node')).toEqual({
      name: 'node',
      found: true,
      version: '24.11.1',
      install: { command: 'brew install node', link: 'https://nodejs.org/en/download' },
    });
  });

  it('a node newer than 26 is fine, and one with an unreadable version is not', () => {
    expect(one('darwin', { ...ALL, node: 'v27.0.0\n' }, 'node')?.install).toBeUndefined();
    expect(one('darwin', { ...ALL, node: 'nonsense' }, 'node')?.install).toBeDefined();
  });

  // offering an install would reinstall a tool that is already there
  it.each([
    ['failed or timed out', false],
    ['printed nothing', ''],
  ] as const)('a tool that %s is found but broken, with nothing to install', (_name, output) => {
    for (const name of ['node', 'git', 'gh', 'docker'] as const) {
      expect(one('darwin', { ...ALL, [name]: output }, name)).toEqual({ name, found: true, broken: true });
    }
  });

  it('describes a broken tool as installed but not running, never as ok', () => {
    expect(describeTool({ name: 'git', found: true, broken: true })).toBe('  broken   git: installed but does not run (try `git --version`)');
    expect(describeTool({ name: 'git', found: true, version: '2.50.1' })).toBe('  ok       git 2.50.1');
  });

  it('docker never gets an install command', () => {
    for (const os of ['darwin', 'win32', 'linux', 'freebsd'] as const) {
      const docker = one(os, {}, 'docker');
      expect(docker?.found).toBe(false);
      expect(docker?.install?.link).toMatch(/^https:\/\/docs\.docker\.com\//);
      expect(docker?.install).not.toHaveProperty('command');
    }
  });

  it('win32 gh command is winget', () => {
    expect(one('win32', {}, 'gh')?.install?.command).toBe('winget install GitHub.cli');
  });

  it('darwin gh command is brew', () => {
    expect(one('darwin', {}, 'gh')?.install?.command).toBe('brew install gh');
  });

  it('linux gh gives a link', () => {
    const gh = one('linux', {}, 'gh');
    expect(gh).toEqual({ name: 'gh', found: false, install: { link: 'https://github.com/cli/cli/blob/trunk/docs/install_linux.md' } });
  });

  it('linux never gets a command: distro packages differ, and NodeSource is set up by a piped download', () => {
    for (const report of check('linux', {})) expect(report.install).not.toHaveProperty('command');
  });

  it('node and git get the brew and winget commands', () => {
    const commands = (os: NodeJS.Platform) => check(os, {}).slice(0, 2).map((report) => report.install?.command);
    expect(commands('darwin')).toEqual(['brew install node', 'brew install git']);
    expect(commands('win32')).toEqual(['winget install OpenJS.NodeJS.LTS', 'winget install Git.Git']);
  });
});

describe('probeVersion', () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
  });
  const probe: Probe = probeVersion;

  it('returns what a real binary prints', () => {
    expect(probe('node')).toMatch(/^v\d+\.\d+\.\d+/);
  });

  it('returns null only when the binary is not there', () => {
    const empty = mkdtempSync(join(tmpdir(), 'no tools '));
    dirs.push(empty);
    vi.stubEnv('PATH', empty);
    expect(probe('docker')).toBeNull();
  });

  it('returns false for a binary that is there and fails', () => {
    vi.stubEnv('NODE_OPTIONS', '--no-such-flag'); // the real node then exits non-zero
    expect(probe('node')).toBe(false);
  });
});

describe('tools step', () => {
  afterEach(removeTempRoots);

  /** A machine without gh, where the install command works (unless `code` says otherwise) and puts gh there. */
  function machine(options: FakeOptions & { missing?: ToolName[]; code?: number } = {}) {
    const { missing = ['gh'], code = 0, ...rest } = options;
    const absent = new Set<ToolName>(missing);
    const installs: Array<{ command: string; interactive: boolean }> = [];
    const fake = fakeContext({
      probe: (name) => (absent.has(name) ? null : ALL[name]),
      install: async (command) => {
        installs.push({ command, interactive: fake.ctx.interactive });
        if (code === 0) absent.delete('gh');
        return code;
      },
      ...rest,
    });
    return { ...fake, installs };
  }

  it('is done when node, git and gh work: Docker is optional', async () => {
    const t = machine({ missing: ['docker'] });
    expect(await toolsStep.detect(t.ctx)).toBe('done');
    await toolsStep.run(t.ctx, {});
    expect(t.output()).toMatch(/docker.*optional/is);
    expect(t.installs).toEqual([]);
  });

  it.each([null, false] as const)('is not done when gh is %s', async (probed) => {
    const t = machine({ probe: (name) => (name === 'gh' ? probed : ALL[name]) });
    expect(await toolsStep.detect(t.ctx)).toBe('todo');
  });

  it('installs only after a yes, with no as the default', async () => {
    const t = machine({ answers: [true] });
    await toolsStep.run(t.ctx, {});
    expect(t.asked).toMatchObject([{ kind: 'confirm', initial: false }]);
    expect(t.asked[0]?.message).toContain('brew install gh');
    expect(t.installs).toEqual([{ command: 'brew install gh', interactive: true }]);
  });

  it('installs nothing after a no', async () => {
    const t = machine({ answers: [false] });
    await expect(toolsStep.run(t.ctx, {})).rejects.toThrow(IncompleteError);
    expect(t.installs).toEqual([]);
  });

  // --yes confirms the steps an agent runs; putting software on the machine has to be asked for by name
  it.each([{}, { yes: true }])('non-interactive never installs without --install (%j)', async (flags) => {
    const t = machine({ interactive: false });
    await expect(toolsStep.run(t.ctx, flags)).rejects.toThrow(IncompleteError);
    expect(t.installs).toEqual([]);
    expect(t.output()).toContain('brew install gh');
    expect(t.output()).toContain('npm run portfolio -- tools --install --yes');
  });

  it('--install without --yes names --yes and installs nothing', async () => {
    const t = machine({ interactive: false });
    await expect(toolsStep.run(t.ctx, { install: true })).rejects.toThrow(MissingFlagError);
    expect(t.installs).toEqual([]);
  });

  it('--install --yes installs', async () => {
    const t = machine({ interactive: false });
    await toolsStep.run(t.ctx, { install: true, yes: true });
    expect(t.installs.map((i) => i.command)).toEqual(['brew install gh']);
  });

  it('is not finished when the install fails', async () => {
    const t = machine({ answers: [true], code: 1 });
    await expect(toolsStep.run(t.ctx, {})).rejects.toThrow(/gh.*new terminal/s);
  });

  it('only links when brew or winget is not there', async () => {
    const t = machine({ has: () => false });
    await expect(toolsStep.run(t.ctx, {})).rejects.toThrow(IncompleteError);
    expect(t.output()).toMatch(/brew is not installed.*https:\/\/cli\.github\.com/s);
    expect(t.installs).toEqual([]);
  });

  it('never offers Docker, even when it is the only thing missing besides gh', async () => {
    const t = machine({ missing: ['gh', 'docker'], answers: [true] });
    await toolsStep.run(t.ctx, {});
    expect(t.installs.map((i) => i.command)).toEqual(['brew install gh']);
  });

  it('offers no second install over a node that is too old', async () => {
    const t = machine({ probe: (name) => (name === 'node' ? 'v24.11.1' : ALL[name]) });
    await expect(toolsStep.run(t.ctx, {})).rejects.toThrow(IncompleteError);
    expect(t.installs).toEqual([]);
  });

  it('has only the --install flag of its own', () => {
    expect(toolsStep.options).toEqual({ install: { type: 'boolean' } });
  });
});
