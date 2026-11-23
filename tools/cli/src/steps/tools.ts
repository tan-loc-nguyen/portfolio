// Which of the tools a fork needs are on this machine, and how to get the others. It only reports: nothing is installed here.
import { spawnSync } from 'node:child_process';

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
