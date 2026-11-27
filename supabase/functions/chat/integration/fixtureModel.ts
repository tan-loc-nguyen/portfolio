// TEST ONLY: the suite fakes Anthropic, so the function it serves is built with the Claude test config, whatever model.yaml says.
// Only the git-ignored generated modules change, and every content:build rewrites them from the clone's own files.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MODEL_CONFIG } from '../../../../packages/shared/src/__fixtures__/claude-model.ts';
import { buildContent } from '../../../../tools/content/src/build.ts';
import { layout } from '../../../../tools/content/src/layout.ts';

/** Rebuilds the generated modules with the Claude test config; returns what puts the clone's own back. */
export function useClaudeModel(root: string): () => void {
  const own = layout(root);
  const dir = mkdtempSync(join(tmpdir(), 'chat-it-config-'));
  try {
    // JSON is YAML, so the real generator validates and writes it
    const modelConfig = join(dir, 'model.yaml');
    writeFileSync(modelConfig, JSON.stringify(MODEL_CONFIG));
    buildContent({ ...own, modelConfig });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return () => void buildContent(own);
}
