// The real context: this clone, this machine and the user's own logins.
import { spawnSync } from 'node:child_process';
import { createSupabaseCorpusDb } from '@portfolio/corpus-tools/db';
import { triggerDeployHook } from '@portfolio/corpus-tools/deploy-hook';
import { forForker } from '@portfolio/platform-tools/commands';
import { createGithub } from '@portfolio/platform-tools/github';
import { listeners } from '@portfolio/platform-tools/local-stack';
import { runProcess, workspaceRoot } from '@portfolio/platform-tools/run';
import { createSupabase } from '@portfolio/platform-tools/supabase';
import { createVercel } from '@portfolio/platform-tools/vercel';
import { terminalOutput as output } from './output';
import { catchSignals, portInUse, startProcess } from './processes';
import type { Context } from './step';
import { probeVersion } from './steps/tools';
import { clackPrompts } from './ui';

export function createContext(interactive: boolean): Context {
  const root = workspaceRoot();
  return {
    root,
    os: process.platform,
    interactive,
    ui: clackPrompts,
    log: (line, level) => output.log(line, level),
    task: (message, run, options) => output.task(message, run, options),
    handoff: {},
    env: process.env,
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    github: createGithub(),
    supabase: createSupabase(),
    supabaseApi: (accessToken) => createSupabase({ accessToken }),
    vercel: createVercel(),
    fetch: (url, init) => fetch(url, init),
    corpusDb: createSupabaseCorpusDb,
    git: (args, opts) => runProcess('git', args, { cwd: root, ...opts }, 'git'),
    probe: probeVersion,
    has: (command) => (spawnSync(command, ['--version'], { timeout: 10_000, windowsHide: true }).error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT',
    async install(command) {
      const [file = '', ...args] = command.split(' ');
      // without a terminal the installer gets a closed stdin, so a question from it cannot hang the run
      const result = await runProcess(file, args, { interactive });
      for (const printed of [result.stdout, result.stderr]) if (printed.trim() !== '') output.log(printed.trim());
      return result.code;
    },
    node: (args) => runProcess(process.execPath, args, { cwd: root }, 'node'),
    docker: (args) => runProcess('docker', args, { timeoutMs: 30_000 }, 'docker'),
    portInUse,
    listeners: (ports) => listeners(ports),
    start: startProcess,
    onSignal: catchSignals,
    raise: (signal) => void process.kill(process.pid, signal),
    loadEvals: async () => (await import('@portfolio/corpus-tools/cli')).loadEvalsEntry(),
    triggerHook: (url) => triggerDeployHook(url, { warn: (line) => output.log(forForker(line), 'warn') }),
  };
}
