// The real context: this clone, this machine and the user's own logins.
import { spawnSync } from 'node:child_process';
import { createSupabaseCorpusDb } from '@portfolio/corpus-tools/db';
import { createGithub } from '@portfolio/platform-tools/github';
import { runProcess, workspaceRoot } from '@portfolio/platform-tools/run';
import { createSupabase } from '@portfolio/platform-tools/supabase';
import { createVercel } from '@portfolio/platform-tools/vercel';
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
    log: (line) => console.log(line),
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
      for (const output of [result.stdout, result.stderr]) if (output.trim() !== '') console.log(output.trim());
      return result.code;
    },
  };
}
