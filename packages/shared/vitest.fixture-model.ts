// Tests see the Claude fixture instead of the generated model config, so a fork's model.yaml never decides a test.
// A test about the configuration itself reads content/assistant/model.yaml.
import { fileURLToPath } from 'node:url';

export const FIXTURE_MODEL_ALIAS = {
  // with or without the extension: an import that slipped past would read the fork's file
  find: /^(\.\.?\/)+generated\/model(\.ts)?$/,
  replacement: fileURLToPath(new URL('./src/__fixtures__/claude-model.ts', import.meta.url)),
};
