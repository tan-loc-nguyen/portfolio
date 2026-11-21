// Runtime-neutral (Web Crypto, no `node:` imports): `fingerprint-check` and the eval commands both run on Node.
import type { CorpusDoc } from '../corpus/schema.ts';
import type { ChatConfig } from './config.ts';
import { CHAT_CONFIG } from './config.ts';
import { buildMessagesRequest } from './prompt.ts';

// A fixed one-document corpus: only the prompt, tool schema, config and document formatting matter here; the real
// documents are covered by the corpus content_hash that is hashed together with this request.
const SAMPLE_DOCS: CorpusDoc[] = [
  {
    slug: 'profile',
    type: 'profile',
    title: 'Profile',
    url: null,
    frontmatter: {
      type: 'profile',
      title: 'Profile',
      name: 'Sample Person',
      tagline: 'Sample tagline',
      email: 'sample@example.com',
      links: { github: 'https://github.com/sample', linkedin: 'https://linkedin.com/in/sample' },
      example_questions: ['Sample question?'],
    },
    body: 'Sample body.',
  },
];

/** The exact text that is hashed: the request the chat sends, built from the sample corpus with a fixed date and question. */
export function fingerprintInput(cfg: ChatConfig = CHAT_CONFIG): string {
  return JSON.stringify(buildMessagesRequest(SAMPLE_DOCS, [], 'fingerprint', cfg, '2000-01-01'));
}

/**
 * D19: an eval pass is valid for one fingerprint = sha-256 of the corpus content_hash and the chat request (system
 * prompt, tool schema, model, max tokens, effort, document formatting). Any change to those means the answers may change,
 * so the last pass no longer counts.
 */
export async function evalFingerprint(contentHash: string, cfg: ChatConfig = CHAT_CONFIG): Promise<string> {
  const bytes = new TextEncoder().encode(`${contentHash}\n${fingerprintInput(cfg)}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
