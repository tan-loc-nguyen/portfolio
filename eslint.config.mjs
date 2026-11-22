// @ts-check
import js from '@eslint/js';
import { builtinModules } from 'node:module';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

// Node built-ins by their bare names too (`fs`, `path/posix`), not only `node:*`.
const NODE_ROOTS = [...new Set(builtinModules.filter((name) => !name.startsWith('_')).map((name) => name.split('/')[0]))];
const NODE_BUILTINS = NODE_ROOTS.flatMap((name) => [name, `${name}/*`]);

export default defineConfig(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/build-showcase/**',
      '.superpowers/**',
      '.playwright-mcp/**',
      'docs/**',
      'corpus.local/**',
      '**/.react-router/**',
      '**/generated/**',
      '**/playwright-report/**',
      '**/test-results/**',
    ],
  },
  {
    files: ['**/*.{js,mjs,cjs,ts,mts,cts}'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
  },
  {
    // shared code also runs on Deno (Edge Function) and its main entry is imported by the browser bundle:
    // - only the node-only files may import node:*;
    // - the model SDKs may only be imported as TYPES (the caller injects the client or model), so they never land in a bundle.
    files: ['packages/shared/src/**/*.ts'],
    ignores: ['packages/shared/src/node.ts', 'packages/shared/src/corpus/parse-dir.ts', 'packages/shared/src/chat/providers/testkit.ts', '**/*.test.ts'],
    rules: {
      'no-restricted-imports': 'off',
      // the same ban for a dynamic import('node:fs') / import('fs'), which the import rule does not see
      'no-restricted-syntax': ['error', { selector: `ImportExpression[source.value=/^(node:|(?:${NODE_ROOTS.join('|')})(\\/|$))/]`, message: 'Node-only import: keep it in a node-only file (src/node.ts, parse-dir.ts).' }],
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['node:*', ...NODE_BUILTINS], message: 'Node-only import: keep it in a node-only file (src/node.ts, parse-dir.ts).' },
            { group: ['@anthropic-ai/sdk', '@anthropic-ai/sdk/*'], allowTypeImports: true, message: 'Import the Anthropic SDK as a type only (`import type`): the client is injected, and a value import would bundle the SDK.' },
            { group: ['@ai-sdk/*'], allowTypeImports: true, message: 'Import the AI SDK as a type only (`import type`): the model is injected, and a value import would bundle the SDK.' },
          ],
        },
      ],
    },
  },
  {
    // apps/web is a browser bundle (D28): nothing server-side or secret-bearing may be imported into it.
    files: ['apps/web/**/*.{ts,tsx}'],
    extends: [tseslint.configs.recommended, reactHooks.configs.flat.recommended],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: '@portfolio/shared/chat', message: 'Server-side chat code (D28): never import it into apps/web. Use the main entry.' },
            { name: '@anthropic-ai/sdk', message: 'The Anthropic SDK and its key stay in the Edge Function (D28).' },
            { name: '@supabase/supabase-js', message: 'The web app talks to the chat Edge Function over HTTP only (D28).' },
            { name: 'postgres', message: 'Database access is build-time only: allowed in *.server.ts files (Task 7.2).' },
            { name: '@portfolio/shared/node', message: 'Node-only entry: allowed in *.server.ts files (Task 7.2).' },
          ],
          patterns: [{ group: ['@anthropic-ai/sdk/*', '@portfolio/shared/chat/*'], message: 'Server-side code: never import it into apps/web (D28).' }],
        },
      ],
    },
  },
  {
    // Build-time loaders: React Router drops *.server files from the client bundle, so these two (and only these)
    // may be used there. The chat entry, the Anthropic SDK and supabase-js stay forbidden everywhere in apps/web.
    files: ['apps/web/**/*.server.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: '@portfolio/shared/chat', message: 'Server-side chat code (D28): never import it into apps/web.' },
            { name: '@anthropic-ai/sdk', message: 'The Anthropic SDK and its key stay in the Edge Function (D28).' },
            { name: '@supabase/supabase-js', message: 'The web app talks to the chat Edge Function over HTTP only (D28).' },
          ],
          // A flat-config override replaces the rule's options, so the patterns of the block above are repeated here.
          patterns: [{ group: ['@anthropic-ai/sdk/*', '@portfolio/shared/chat/*'], message: 'Server-side code: never import it into apps/web (D28).' }],
        },
      ],
    },
  },
);
