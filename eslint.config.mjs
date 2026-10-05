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
    // shared code also runs on Deno (Edge Function), so only the node-only files may import node:*.
    files: ['packages/shared/src/**/*.ts'],
    ignores: ['packages/shared/src/node.ts', 'packages/shared/src/corpus/parse-dir.ts', '**/*.test.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ group: ['node:*'], message: 'Node-only import: keep it in a node-only file (src/node.ts, parse-dir.ts).' }] }],
    },
  },
);
