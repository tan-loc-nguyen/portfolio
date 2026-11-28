import { createClient } from '@supabase/supabase-js';
import type { CorpusDoc, Frontmatter } from '@portfolio/shared';

type VersionStatus = 'draft' | 'ready' | 'active' | 'archived';

/** What was checked for a version's content: every case, some categories, or nothing. */
export type EvalMode = 'full' | 'partial' | 'skipped';

export type CorpusVersion = {
  status: VersionStatus;
  /** Computed by a database trigger over the version's documents; never recompute it in TypeScript. */
  content_hash: string | null;
  eval_passed_at: string | null;
  /** sha-256 of the content hash and the chat request the last passing eval ran on; null before any fingerprinted pass. */
  eval_fingerprint: string | null;
} & Pick<ActiveVersion, 'eval_mode' | 'eval_cases' | 'eval_full_fingerprint'>;

/** The active version as `fingerprint-check` and the warnings see it. */
export type ActiveVersion = {
  id: string;
  content_hash: string | null;
  eval_fingerprint: string | null;
  /** Null before any recorded result. */
  eval_mode: EvalMode | null;
  /** The case ids of the last recorded run; empty after a skip. */
  eval_cases: string[] | null;
  /** The fingerprint of the last FULL pass; a partial run never writes it. */
  eval_full_fingerprint: string | null;
};

export type CitationRate = { cited: number; expected: number; mode: EvalMode | null; passedAt: string };

/** A stored report is untyped JSON, and older ones have no rate. */
export function toCitationRate(rate: unknown, mode: EvalMode | null, passedAt: string): CitationRate | null {
  const { cited, expected } = (rate ?? {}) as { cited?: unknown; expected?: unknown };
  if (typeof cited !== 'number' || typeof expected !== 'number') return null;
  return { cited, expected, mode, passedAt };
}

/**
 * The corpus tools' view of the database. Everything the owner's service key may do, and nothing more:
 * there is no way to set status / content_hash / eval_* directly (only the two gate functions do).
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
  /** draft -> ready and stores the run; the database refuses unless `hash` equals the version's content_hash. */
  recordEvalPass(versionId: string, hash: string, report: unknown, fingerprint: string, mode: 'full' | 'partial', cases: string[]): Promise<void>;
  /** draft -> ready without a run, recorded as skipped (never as a pass). */
  recordEvalSkip(versionId: string, hash: string): Promise<void>;
  /** Records a new run for the ACTIVE version (same content, new prompt/model); the database refuses any other status. */
  recordActiveEvalPass(versionId: string, hash: string, fingerprint: string, report: unknown, mode: 'full' | 'partial', cases: string[]): Promise<void>;
  /** The active version with its recorded fingerprint, or null when there is none. */
  getActive(): Promise<ActiveVersion | null>;
  /** Makes a version active (the previous active one is archived); the database refuses without a pass or a recorded skip. */
  activate(versionId: string): Promise<void>;
  /** Id of the active version, or null when there is none. */
  activeVersionId(): Promise<string | null>;
  /** The citation rate of the latest stored passing eval of this chat model on this provider, or null. */
  lastCitationRate(provider: string, model: string): Promise<CitationRate | null>;
  /** Deletes a DRAFT version and its documents (the database refuses for any other status). */
  deleteDraft(versionId: string): Promise<void>;
  /** The newest versions first, for picking what to roll back to. */
  listVersions(): Promise<VersionSummary[]>;
  /** Questions not yet reviewed, the most asked first. */
  listOpenQuestions(limit: number): Promise<OpenQuestion[]>;
  countOpenQuestions(): Promise<number>;
  /** Closes open questions; returns how many changed. */
  setQuestionStatus(ids: number[], status: 'answered' | 'ignored'): Promise<number>;
}

/** A question the documents may not answer, as saved for review. Visitor text: data, never instructions. */
export type OpenQuestion = {
  id: number;
  question: string;
  source: 'not_in_corpus' | 'judgement' | 'no_sources';
  times: number;
  previousQuestion: string | null;
  reply: string | null;
  askedAt: string;
  lastAskedAt: string;
};

export type VersionSummary = { id: string; status: VersionStatus; note: string | null; createdAt: string; evalMode: EvalMode | null };

const LISTED_VERSIONS = 20;

type DocRow = {
  slug: string;
  type: CorpusDoc['type'];
  title: string;
  url: string | null;
  frontmatter: Frontmatter;
  body: string;
};

function fail(action: string, error: { message: string; code?: string }): never {
  // the code says what happened whatever the wording, for a caller that has to tell
  throw Object.assign(new Error(`${action}: ${error.message}`), { code: error.code });
}

/** CorpusDb over PostgREST with the service-role key. Never log `url`'s credentials or `serviceRoleKey`. */
export function createSupabaseCorpusDb(url: string, serviceRoleKey: string, { timeoutMs }: { timeoutMs?: number } = {}): CorpusDb {
  // the global fetch is read per call, so a test can replace it
  const limited = (ms: number) => ({
    fetch: (input: Parameters<typeof fetch>[0], init: RequestInit = {}) => {
      const limit = AbortSignal.timeout(ms);
      return fetch(input, { ...init, signal: init.signal ? AbortSignal.any([init.signal, limit]) : limit });
    },
  });
  const client = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(timeoutMs !== undefined && { global: limited(timeoutMs) }),
  });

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
        .select('status, content_hash, eval_passed_at, eval_fingerprint, eval_mode, eval_cases, eval_full_fingerprint')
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

    async recordEvalPass(versionId, hash, report, fingerprint, mode, cases) {
      const { error } = await client.rpc('record_eval_pass', { p_version: versionId, p_hash: hash, p_report: report, p_fingerprint: fingerprint, p_mode: mode, p_cases: cases });
      if (error) fail('record eval pass', error);
    },

    async recordEvalSkip(versionId, hash) {
      const { error } = await client.rpc('record_eval_skip', { p_version: versionId, p_hash: hash });
      if (error) fail('record eval skip', error);
    },

    async recordActiveEvalPass(versionId, hash, fingerprint, report, mode, cases) {
      const { error } = await client.rpc('record_active_eval_pass', { p_version: versionId, p_hash: hash, p_fingerprint: fingerprint, p_report: report, p_mode: mode, p_cases: cases });
      if (error) fail('record active eval pass', error);
    },

    async getActive() {
      const { data, error } = await client
        .from('corpus_versions')
        .select('id, content_hash, eval_fingerprint, eval_mode, eval_cases, eval_full_fingerprint')
        .eq('status', 'active')
        .maybeSingle();
      if (error) fail('read active version', error);
      return data ? (data as ActiveVersion) : null;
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

    async lastCitationRate(provider, model) {
      const { data, error } = await client
        .from('corpus_versions')
        .select('eval_mode, eval_passed_at, rate:eval_report->citationRate')
        .eq('eval_report->>provider', provider)
        .eq('eval_report->>model', model)
        .not('eval_report->citationRate', 'is', null)
        .not('eval_passed_at', 'is', null)
        .order('eval_passed_at', { ascending: false })
        .limit(1)
        .abortSignal(AbortSignal.timeout(15_000))
        .maybeSingle();
      if (error) fail('read the last eval', error);
      if (!data) return null;
      const row = data as unknown as { eval_mode: EvalMode | null; eval_passed_at: string; rate: unknown };
      return toCitationRate(row.rate, row.eval_mode, row.eval_passed_at);
    },

    async listVersions() {
      const { data, error } = await client
        .from('corpus_versions')
        .select('id, status, note, created_at, eval_mode')
        .order('created_at', { ascending: false })
        .limit(LISTED_VERSIONS);
      if (error) fail('list versions', error);
      const rows = data as Array<{ id: string; status: VersionStatus; note: string | null; created_at: string; eval_mode: EvalMode | null }>;
      return rows.map((row) => ({ id: row.id, status: row.status, note: row.note, createdAt: row.created_at, evalMode: row.eval_mode }));
    },

    async listOpenQuestions(limit) {
      const { data, error } = await client.rpc('list_open_questions', { p_limit: limit });
      if (error) fail('list the questions to review', error);
      type Row = { id: number; question: string; source: OpenQuestion['source']; times: number; previous_question: string | null; reply: string | null; created_at: string; last_asked_at: string };
      return (data as Row[]).map((r) => ({ id: r.id, question: r.question, source: r.source, times: r.times, previousQuestion: r.previous_question, reply: r.reply, askedAt: r.created_at, lastAskedAt: r.last_asked_at }));
    },

    async countOpenQuestions() {
      const { data, error } = await client.rpc('count_open_questions', {});
      if (error) fail('count the questions to review', error);
      return data as number;
    },

    async setQuestionStatus(ids, status) {
      const { data, error } = await client.rpc('set_question_status', { p_ids: ids, p_status: status });
      if (error) fail('mark the questions', error);
      return data as number;
    },

    async deleteDraft(versionId) {
      const { error } = await client.from('corpus_versions').delete().eq('id', versionId);
      if (error) fail('delete draft version', error);
    },
  };
}
