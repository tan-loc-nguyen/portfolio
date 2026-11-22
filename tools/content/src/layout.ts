import { join, resolve } from 'node:path';

export const REPO_ROOT = resolve(import.meta.dirname, '../../..');

export const PERSONAL_HINT = 'Create it with `cp -r data/example data/personal`, then replace the example text with yours (see data/README.md).';

/** Where every content file lives and where the generated modules go, for one repo root (tests pass a temp root). */
export function layout(root: string = REPO_ROOT) {
  const content = join(root, 'content');
  const data = join(root, 'data');
  return {
    root,
    content,
    systemPrompt: join(content, 'assistant/system-prompt.md'),
    citationMarkers: join(content, 'assistant/citation-markers.md'),
    uiCopy: join(content, 'assistant/ui-copy.yaml'),
    modelConfig: join(content, 'assistant/model.yaml'),
    genericChecks: join(content, 'assistant/checks'),
    funFacts: join(content, 'game/fun-facts.json'),
    funFactsSources: join(content, 'game/fun-facts.sources.md'),
    data,
    example: join(data, 'example'),
    personal: join(data, 'personal'),
    generated: {
      prompt: join(root, 'packages/shared/src/generated/prompt.ts'),
      model: join(root, 'packages/shared/src/generated/model.ts'),
      uiCopy: join(root, 'apps/web/app/generated/ui-copy.json'),
      funFacts: join(root, 'apps/web/app/generated/fun-facts.json'),
    },
  };
}
export type Layout = ReturnType<typeof layout>;

export const LAYOUT = layout();
export const corpusDir = (dataDir: string): string => join(dataDir, 'corpus');
export const checksDir = (dataDir: string): string => join(dataDir, 'checks');
