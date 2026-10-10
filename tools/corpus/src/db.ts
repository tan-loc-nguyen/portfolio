import { createClient } from '@supabase/supabase-js';
import type { CorpusDoc, Frontmatter } from '@portfolio/shared';

export type VersionStatus = 'draft' | 'ready' | 'active' | 'archived';

export type CorpusVersion = {
  status: VersionStatus;
  /** Computed by a database trigger over the version's documents; never recompute it in TypeScript. */
  content_hash: string | null;
  eval_passed_at: string | null;
};

/**
 * The corpus tools' view of the database. Everything the owner's service key may do, and nothing more:
 * there is no way to set status / content_hash / eval_* directly (D17: only the two gate functions do).
 */
export interface CorpusDb {
  /** Creates an empty draft version and returns its id. */
  createDraft(note: string): Promise<string>;
  /** Inserts documents into a draft version, all or nothing (one statement). */
  insertDocs(versionId: string, docs: CorpusDoc[]): Promise<void>;
  /** Throws when the version does not exist. */
  getVersion(versionId: string): Promise<CorpusVersion>;
  /** Documents of a version, ordered by slug. */
  getDocs(versionId: string): Promise<CorpusDoc[]>;
  /** draft -> ready; the database refuses unless `hash` equals the version's content_hash. */
  recordEvalPass(versionId: string, hash: string, report: unknown): Promise<void>;
  /** Makes a version active (the previous active one is archived); the database refuses without a passing eval. */
  activate(versionId: string): Promise<void>;
  /** Id of the active version, or null when there is none. */
  activeVersionId(): Promise<string | null>;
  /** Deletes a DRAFT version and its documents (the database refuses for any other status). */
  deleteDraft(versionId: string): Promise<void>;
}

type DocRow = {
  slug: string;
  type: CorpusDoc['type'];
  title: string;
  url: string | null;
  frontmatter: Frontmatter;
  body: string;
};

function fail(action: string, error: { message: string }): never {
  throw new Error(`${action}: ${error.message}`);
}

/** CorpusDb over PostgREST with the service-role key. Never log `url`'s credentials or `serviceRoleKey`. */
export function createSupabaseCorpusDb(url: string, serviceRoleKey: string): CorpusDb {
  const client = createClient(url, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

  return {
    async createDraft(note) {
      const { data, error } = await client.from('corpus_versions').insert({ note }).select('id').single();
      if (error) fail('create draft version', error);
      return data.id as string;
    },

    async insertDocs(versionId, docs) {
      const rows = docs.map((d) => ({
        version_id: versionId,
        slug: d.slug,
        type: d.type,
        title: d.title,
        url: d.url,
        frontmatter: d.frontmatter,
        body: d.body,
      }));
      // One request = one statement = atomic: either every document lands or none does.
      const { error } = await client.from('corpus_documents').insert(rows);
      if (error) fail('insert documents', error);
    },

    async getVersion(versionId) {
      const { data, error } = await client
        .from('corpus_versions')
        .select('status, content_hash, eval_passed_at')
        .eq('id', versionId)
        .maybeSingle();
      if (error) fail('read version', error);
      if (!data) throw new Error(`corpus version ${versionId} not found`);
      return data as CorpusVersion;
    },

    async getDocs(versionId) {
      const { data, error } = await client
        .from('corpus_documents')
        .select('slug, type, title, url, frontmatter, body')
        .eq('version_id', versionId)
        .order('slug');
      if (error) fail('read documents', error);
      return (data as DocRow[]).map((row) => ({ ...row }));
    },

    async recordEvalPass(versionId, hash, report) {
      const { error } = await client.rpc('record_eval_pass', { p_version: versionId, p_hash: hash, p_report: report });
      if (error) fail('record eval pass', error);
    },

    async activate(versionId) {
      const { error } = await client.rpc('activate_corpus_version', { p_version: versionId });
      if (error) fail('activate version', error);
    },

    async activeVersionId() {
      const { data, error } = await client.from('corpus_versions').select('id').eq('status', 'active').maybeSingle();
      if (error) fail('read active version', error);
      return data ? (data.id as string) : null;
    },

    async deleteDraft(versionId) {
      const { error } = await client.from('corpus_versions').delete().eq('id', versionId);
      if (error) fail('delete draft version', error);
    },
  };
}
