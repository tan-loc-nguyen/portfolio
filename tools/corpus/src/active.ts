import { createClient } from '@supabase/supabase-js';
import type { CorpusDoc, DocType, Frontmatter } from '@portfolio/shared';

/** Rows of `public.active_corpus` (supabase/migrations/0004_reader.sql). */
export type ActiveRow = {
  version_id: string;
  content_hash: string | null;
  slug: string;
  type: string;
  title: string;
  url: string | null;
  frontmatter: unknown;
  body: string;
};

const COLUMNS = 'version_id, content_hash, slug, type, title, url, frontmatter, body';

/** Its message and code are safe to print: neither holds the URL or the key. */
export class ActiveReadError extends Error {
  override readonly name = 'ActiveReadError';
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** Throws for a secret or service key: this read must never run with admin rights. */
export function assertPublishableKey(key: string): void {
  let role: unknown;
  const payload = key.split('.')[1];
  if (key.startsWith('eyJ') && payload !== undefined) {
    try {
      role = (JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { role?: unknown }).role;
    } catch {
      role = undefined;
    }
  }
  if (key.startsWith('sb_secret_') || role === 'service_role') {
    throw new ActiveReadError('SUPABASE_PUBLISHABLE_KEY is a secret (service) key: use the publishable (anon) key');
  }
}

/** The active corpus over PostgREST with the publishable key, ordered by slug. Errors never hold the URL or the key. */
export async function readActiveRows(
  url: string,
  publishableKey: string,
  options: { signal?: AbortSignal; fetch?: typeof fetch } = {},
): Promise<ActiveRow[]> {
  assertPublishableKey(publishableKey);
  const client = createClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(options.fetch && { global: { fetch: options.fetch } }),
  });
  // no retries: a failure must surface within the caller's timeout
  let query = client.from('active_corpus').select(COLUMNS).order('slug').retry(false);
  if (options.signal) query = query.abortSignal(options.signal);
  const { data, error, status } = await query;
  if (error) throw new ActiveReadError('could not read the active corpus', error.code || (status > 0 ? `HTTP_${status}` : 'FETCH_FAILED'));
  return data as unknown as ActiveRow[];
}

export function activeRowsToDocs(rows: readonly ActiveRow[]): CorpusDoc[] {
  return rows.map((r) => ({
    slug: r.slug,
    type: r.type as DocType,
    title: r.title,
    url: r.url,
    frontmatter: r.frontmatter as Frontmatter,
    body: r.body,
  }));
}
