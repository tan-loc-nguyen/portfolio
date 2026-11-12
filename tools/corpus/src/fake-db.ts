// In-memory CorpusDb for tests. It mimics the database rules the tools rely on: drafts only accept
// documents, and content_hash is computed by the "database" (here a hash with a recognisable prefix),
// never by the code under test.
import { createHash, randomUUID } from 'node:crypto';
import type { CorpusDoc } from '@portfolio/shared';
import type { ActiveVersion, CorpusDb, CorpusVersion } from './db';

type Row = CorpusVersion & { note: string; docs: CorpusDoc[] };
const FINGERPRINT = /^[0-9a-f]{64}$/;

export class FakeCorpusDb implements CorpusDb {
  readonly versions = new Map<string, Row>();
  failInsertDocs: Error | null = null;
  failDeleteDraft: Error | null = null;
  failActivate: Error | null = null;
  /** The eval report stored by recordEvalPass, per version. */
  readonly reports = new Map<string, unknown>();

  async createDraft(note: string): Promise<string> {
    const id = randomUUID();
    this.versions.set(id, { status: 'draft', content_hash: null, eval_passed_at: null, eval_fingerprint: null, note, docs: [] });
    return id;
  }

  async insertDocs(versionId: string, docs: CorpusDoc[]): Promise<void> {
    if (this.failInsertDocs) throw this.failInsertDocs;
    const row = this.row(versionId);
    if (row.status !== 'draft') throw new Error(`corpus version ${versionId} is ${row.status} and its documents are immutable`);
    row.docs = [...row.docs, ...structuredClone(docs)];
    const payload = JSON.stringify([...row.docs].sort((a, b) => (a.slug < b.slug ? -1 : 1)));
    row.content_hash = `db:${createHash('sha256').update(payload).digest('hex')}`;
  }

  async getVersion(versionId: string): Promise<CorpusVersion> {
    const { status, content_hash, eval_passed_at, eval_fingerprint } = this.row(versionId);
    return { status, content_hash, eval_passed_at, eval_fingerprint };
  }

  async getDocs(versionId: string): Promise<CorpusDoc[]> {
    return structuredClone(this.row(versionId).docs).sort((a, b) => (a.slug < b.slug ? -1 : 1));
  }

  async recordEvalPass(versionId: string, hash: string, report: unknown, fingerprint: string): Promise<void> {
    const row = this.row(versionId);
    if (!FINGERPRINT.test(fingerprint)) throw new Error('the eval fingerprint must be 64 lowercase hex characters (sha-256)');
    if (hash !== row.content_hash) throw new Error('eval hash does not match the content hash');
    row.status = 'ready';
    this.reports.set(versionId, report);
    row.eval_fingerprint = fingerprint;
    row.eval_passed_at = new Date().toISOString();
  }

  async recordActiveEvalPass(versionId: string, hash: string, fingerprint: string, report: unknown): Promise<void> {
    const row = this.row(versionId);
    if (!FINGERPRINT.test(fingerprint)) throw new Error('the eval fingerprint must be 64 lowercase hex characters (sha-256)');
    if (row.status !== 'active') throw new Error(`corpus version ${versionId} is ${row.status}; only the active version can record an eval pass this way`);
    if (hash !== row.content_hash) throw new Error('eval hash does not match the content hash');
    this.reports.set(versionId, report);
    row.eval_fingerprint = fingerprint;
    row.eval_passed_at = new Date().toISOString();
  }

  async getActive(): Promise<ActiveVersion | null> {
    for (const [id, row] of this.versions) if (row.status === 'active') return { id, content_hash: row.content_hash, eval_fingerprint: row.eval_fingerprint };
    return null;
  }

  async activate(versionId: string): Promise<void> {
    if (this.failActivate) throw this.failActivate;
    const row = this.row(versionId);
    // Mirrors activate_corpus_version: refuses an already-active version and one without a passing eval.
    if (row.status === 'active') throw new Error(`corpus version ${versionId} is already active`);
    if (row.eval_passed_at === null) throw new Error(`corpus version ${versionId} has no passing eval for its current content`);
    for (const other of this.versions.values()) if (other.status === 'active') other.status = 'archived';
    row.status = 'active';
  }

  async activeVersionId(): Promise<string | null> {
    for (const [id, row] of this.versions) if (row.status === 'active') return id;
    return null;
  }

  async deleteDraft(versionId: string): Promise<void> {
    if (this.failDeleteDraft) throw this.failDeleteDraft;
    if (this.row(versionId).status !== 'draft') throw new Error('only a draft can be deleted');
    this.versions.delete(versionId);
  }

  private row(versionId: string): Row {
    const row = this.versions.get(versionId);
    if (!row) throw new Error(`corpus version ${versionId} not found`);
    return row;
  }
}
