// CI only (ci.yml, job `forker`): turns the throwaway checkout into a stand-in fork before `pnpm test`, so a test that reads
// the shipped model.yaml or supabase/config.toml fails here and not on someone's fork.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { workspaceRoot } from '@portfolio/platform-tools/run';

// made-up ids and prices that nothing else uses, on both providers that are not the shipped one
const MODEL = {
  chat: { provider: 'openrouter', model: 'stand-in-vendor/stand-in-chat', prices: { input: 0.7, output: 2.9, cacheRead: 0.7, cacheWrite: 0.9 } },
  judge: { provider: 'openai', model: 'stand-in-judge', prices: { input: 5.5, output: 21, cacheRead: 5.5, cacheWrite: 7 } },
};
// outside the CLI's default 5432x, which repo.test.ts refuses for any fork too
const FIRST_PORT = 47100;

/** JSON is YAML. */
export const forkerModelYaml = (): string => `${JSON.stringify(MODEL, null, 2)}\n`;

/** Another project id and another number for every port line; the rest stays. */
export function forkerSupabaseConfig(toml: string): string {
  let port = FIRST_PORT;
  return toml
    .replace(/^(project_id *= *")([\w-]+)"/m, '$1$2-stand-in"')
    .replace(/^((?:\w+_)?port *= *)\d+/gm, (_line, key: string) => `${key}${port++}`);
}

const FILES: ReadonlyArray<[path: string, next: (text: string) => string]> = [
  ['content/assistant/model.yaml', forkerModelYaml],
  ['supabase/config.toml', forkerSupabaseConfig],
];

export function applyForkerConfig(root: string, env: Readonly<Record<string, string | undefined>>): void {
  if (env['GITHUB_ACTIONS'] !== 'true') throw new Error('forkerConfig overwrites model.yaml and supabase/config.toml, so it only runs in GitHub Actions. Nothing was written.');
  for (const [path, next] of FILES) writeFileSync(join(root, path), next(readFileSync(join(root, path), 'utf8')));
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  applyForkerConfig(workspaceRoot(), process.env);
  console.log(`this checkout now has a stand-in fork's ${FILES.map(([path]) => path).join(' and ')}`);
}
