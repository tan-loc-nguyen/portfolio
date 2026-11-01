import { execFile } from 'node:child_process';
import { join, relative, sep } from 'node:path';
import type { Plugin } from 'vite';

/** True for a path inside `<root>/content`. */
export function isContentFile(root: string, file: string): boolean {
  const rel = relative(join(root, 'content'), file);
  return rel !== '' && !rel.startsWith('..') && !rel.startsWith(sep);
}

/** Dev only: rebuilds the generated modules when a file under content/ changes (Vite then hot-reloads what imports them). */
export function contentWatch(root: string): Plugin {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const rebuild = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      execFile(process.execPath, ['--import', 'tsx', join(root, 'tools/content/src/cli.ts'), 'build'], { cwd: root }, (error, stdout, stderr) => {
        // a bad edit is reported and the last good build stays in place
        if (error) console.error(stderr.trim() || error.message);
        else console.info(stdout.trim());
      });
    }, 100);
  };
  return {
    name: 'content-watch',
    apply: 'serve',
    configureServer(server) {
      server.watcher.add(join(root, 'content'));
      for (const event of ['add', 'change', 'unlink'] as const) {
        server.watcher.on(event, (file) => {
          if (isContentFile(root, file)) rebuild();
        });
      }
    },
  };
}
