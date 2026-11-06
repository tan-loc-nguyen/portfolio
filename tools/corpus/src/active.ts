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

/** The active corpus over PostgREST with the service key, ordered by slug. Errors never hold the URL or the key. */
export async function readActiveRows(
  url: string,
  key: string,
  options: { signal?: AbortSignal; fetch?: typeof fetch } = {},
): Promise<ActiveRow[]> {
  const client = createClient(url, key, {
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
