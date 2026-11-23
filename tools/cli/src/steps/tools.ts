// Which of the tools a fork needs are on this machine, and how to get the others. The step installs only what was agreed to.
import { spawnSync } from 'node:child_process';
import { portfolioCommand } from '@portfolio/platform-tools/commands';
import { IncompleteError, MissingFlagError, type Context, type Flags, type Step } from '../step';

export type ToolName = 'node' | 'git' | 'gh' | 'docker';
/** `install` is set when the tool is missing or too old (without a `command`, only the link is offered); `broken`: installed but does not run. */
export type ToolReport = { name: ToolName; found: boolean; version?: string; broken?: true; install?: { command?: string; link: string } };
/** What `<name> --version` prints; null when it is not installed, false when it is but fails. */
export type Probe = (name: ToolName) => string | false | null;

const MIN_NODE = 26;

// No Linux commands: distro packages differ (and are often older than Node 26). Docker is only ever linked.
const INSTALL: Record<ToolName, { darwin?: string; win32?: string; link: string; linuxLink?: string }> = {
  node: { darwin: 'brew install node', win32: 'winget install OpenJS.NodeJS.LTS', link: 'https://nodejs.org/en/download', linuxLink: 'https://github.com/nodesource/distributions' },
  git: { darwin: 'brew install git', win32: 'winget install Git.Git', link: 'https://git-scm.com/downloads' },
  gh: { darwin: 'brew install gh', win32: 'winget install GitHub.cli', link: 'https://cli.github.com', linuxLink: 'https://github.com/cli/cli/blob/trunk/docs/install_linux.md' },
  docker: { link: 'https://docs.docker.com/get-started/get-docker/' },
};

function installFor(name: ToolName, os: NodeJS.Platform): NonNullable<ToolReport['install']> {
  const { darwin, win32, link, linuxLink } = INSTALL[name];
  const command = os === 'darwin' ? darwin : os === 'win32' ? win32 : undefined;
  return { ...(command ? { command } : {}), link: os === 'linux' ? (linuxLink ?? link) : link };
}

export function checkTools(os: NodeJS.Platform, probe: Probe): ToolReport[] {
  return (Object.keys(INSTALL) as ToolName[]).map((name) => {
    const output = probe(name);
    if (output === null) return { name, found: false, install: installFor(name, os) };
    // no install offer: it is already there
    if (!output) return { name, found: true, broken: true };
    const version = /\d+\.\d+\.\d+/.exec(output)?.[0];
    const usable = name !== 'node' || Number(version?.split('.')[0]) >= MIN_NODE;
    return { name, found: true, ...(version ? { version } : {}), ...(usable ? {} : { install: installFor(name, os) }) };
  });
}

// All four are real executables on every OS (never a Windows .cmd shim), so no shell is needed.
export const probeVersion: Probe = (name) => {
  const result = spawnSync(name, ['--version'], { encoding: 'utf8', timeout: 10_000, windowsHide: true });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return null;
  // a timeout leaves no exit status
  return result.status === 0 ? result.stdout : false;
};

export function describeTool({ name, found, version, broken, install }: ToolReport): string {
  if (broken) return `  broken   ${name}: installed but does not run (try \`${name} --version\`)`;
  const have = [name, version].filter(Boolean).join(' ');
  if (!install) return `  ok       ${have}`;
  const how = install.command ? `${install.command}  (or ${install.link})` : install.link;
  return `  ${found ? 'too old' : 'missing'}  ${have}: ${how}`;
}

/** Docker is not here: only the local database and the chat preview need it, and it is only ever linked. */
const REQUIRED: ToolName[] = ['node', 'git', 'gh'];
const usable = ({ found, install, broken }: ToolReport) => found && !install && !broken;
const notReady = (reports: ToolReport[]) => reports.filter((report) => REQUIRED.includes(report.name) && !usable(report));

async function offerInstall(ctx: Context, flags: Flags, { name, found, install }: ToolReport): Promise<void> {
  const command = install?.command;
  // never over a tool that is there but too old: the old one can stay first on PATH
  if (found || !install || !command) return;
  const manager = command.split(' ')[0] ?? '';
  if (!ctx.has(manager)) {
    ctx.log(`${manager} is not installed, so install ${name} from ${install.link}`);
    return;
  }
  if (ctx.interactive) {
    if (!(await ctx.ui.confirm(`Install ${name} now? This runs \`${command}\``, false))) return;
  } else if (flags['install'] !== true) {
    // --yes alone confirms steps; putting software on the machine also has to be asked for by name
    ctx.log(`To install ${name}, run \`${command}\` yourself, or \`${portfolioCommand('tools', '--install', '--yes')}\`.`);
    return;
  } else if (flags['yes'] !== true) {
    throw new MissingFlagError('--yes', `needed to confirm \`${command}\``);
  }
  const code = await ctx.install(command);
  if (code !== 0) ctx.log(`\`${command}\` failed (exit ${code}). You can install ${name} from ${install.link}`);
}

export const toolsStep: Step = {
  id: 'tools',
  title: 'Tools',
  options: { install: { type: 'boolean' } },
  detect: async (ctx) => (notReady(checkTools(ctx.os, ctx.probe)).length === 0 ? 'done' : 'todo'),
  async run(ctx, flags) {
    const reports = checkTools(ctx.os, ctx.probe);
    for (const report of reports) {
      ctx.log(`${describeTool(report)}${report.name === 'docker' ? '  (optional: only for the local database and the chat preview)' : ''}`);
    }
    for (const report of notReady(reports)) await offerInstall(ctx, flags, report);
    const left = notReady(checkTools(ctx.os, ctx.probe)).map((report) => report.name);
    if (left.length > 0) {
      throw new IncompleteError(`Still needed: ${left.join(', ')}. After installing, open a new terminal (so it is found) and run \`${portfolioCommand()}\`.`);
    }
  },
};
