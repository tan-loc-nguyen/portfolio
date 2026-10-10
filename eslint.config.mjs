// @ts-check
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '.superpowers/**',
      '.playwright-mcp/**',
      'docs/**',
      'corpus.local/**',
    ],
  },
  {
    files: ['**/*.{js,mjs,cjs,ts,mts,cts}'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
  },
  {
    // shared code also runs on Deno (Edge Function) and its main entry is imported by the browser bundle:
    // - only the node-only files may import node:*;
    // - the Anthropic SDK may only be imported as a TYPE (the client is injected by the caller), so it never lands in a bundle.
    files: ['packages/shared/src/**/*.ts'],
    ignores: ['packages/shared/src/node.ts', 'packages/shared/src/corpus/parse-dir.ts', '**/*.test.ts'],
    rules: {
      'no-restricted-imports': 'off',
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['node:*'], message: 'Node-only import: keep it in a node-only file (src/node.ts, parse-dir.ts).' },
            { group: ['@anthropic-ai/sdk', '@anthropic-ai/sdk/*'], allowTypeImports: true, message: 'Import the Anthropic SDK as a type only (`import type`): the client is injected, and a value import would bundle the SDK.' },
          ],
        },
      ],
    },
  },
);
