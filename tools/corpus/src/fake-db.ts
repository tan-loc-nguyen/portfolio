// In-memory CorpusDb for tests. It mimics the database rules the tools rely on: drafts only accept
// documents, and content_hash is computed by the "database" (here a hash with a recognisable prefix),
// never by the code under test.
import { createHash, randomUUID } from 'node:crypto';
import type { CorpusDoc } from '@portfolio/shared';
import { toCitationRate, type ActiveVersion, type CitationRate, type CorpusDb, type CorpusVersion, type OpenQuestion, type VersionSummary } from './db';

type Row = CorpusVersion & { note: string; docs: CorpusDoc[]; skipped: boolean };
const FINGERPRINT = /^[0-9a-f]{64}$/;

function assertPassArgs(fingerprint: string, cases: string[]): void {
  if (!FINGERPRINT.test(fingerprint)) throw new Error('the eval fingerprint must be 64 lowercase hex characters (sha-256)');
  if (cases.length === 0) throw new Error('a pass must list the case ids it ran');
}

export class FakeCorpusDb implements CorpusDb {
  readonly versions = new Map<string, Row>();
  failInsertDocs: Error | null = null;
  failDeleteDraft: Error | null = null;
  failActivate: Error | null = null;
  /** The saved questions, each with its review status. */
  questions: Array<OpenQuestion & { status: 'new' | 'answered' | 'ignored' }> = [];

  async listOpenQuestions(limit: number): Promise<OpenQuestion[]> {
    return this.questions.filter((q) => q.status === 'new').sort((a, b) => b.times - a.times).slice(0, limit).map(({ id, question, source, times, previousQuestion, reply, askedAt, lastAskedAt }) => ({ id, question, source, times, previousQuestion, reply, askedAt, lastAskedAt }));
  }

  async countOpenQuestions(): Promise<number> {
    return this.questions.filter((q) => q.status === 'new').length;
  }

  async setQuestionStatus(ids: number[], status: 'answered' | 'ignored'): Promise<number> {
    const changed = this.questions.filter((q) => q.status === 'new' && ids.includes(q.id));
    for (const question of changed) question.status = status;
    return changed.length;
  }
  /** The eval report stored by a recorded pass, per version. */
  readonly reports = new Map<string, unknown>();

  async createDraft(note: string): Promise<string> {
    const id = randomUUID();
    this.versions.set(id, { status: 'draft', content_hash: null, eval_passed_at: null, eval_fingerprint: null, eval_mode: null, eval_cases: null, eval_full_fingerprint: null, note, docs: [], skipped: false });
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
    const { status, content_hash, eval_passed_at, eval_fingerprint, eval_mode, eval_cases, eval_full_fingerprint } = this.row(versionId);
    return { status, content_hash, eval_passed_at, eval_fingerprint, eval_mode, eval_cases, eval_full_fingerprint };
  }

  async getDocs(versionId: string): Promise<CorpusDoc[]> {
    return structuredClone(this.row(versionId).docs).sort((a, b) => (a.slug < b.slug ? -1 : 1));
  }

  async recordEvalPass(versionId: string, hash: string, report: unknown, fingerprint: string, mode: 'full' | 'partial', cases: string[]): Promise<void> {
    assertPassArgs(fingerprint, cases);
    const row = this.draftFor(versionId, hash);
    row.status = 'ready';
    this.store(versionId, row, report, fingerprint, mode, cases);
  }

  async recordEvalSkip(versionId: string, hash: string): Promise<void> {
    const row = this.draftFor(versionId, hash);
    Object.assign(row, { status: 'ready', eval_mode: 'skipped', eval_cases: [], skipped: true });
  }

  async recordActiveEvalPass(versionId: string, hash: string, fingerprint: string, report: unknown, mode: 'full' | 'partial', cases: string[]): Promise<void> {
    assertPassArgs(fingerprint, cases);
    const row = this.row(versionId);
    if (row.status !== 'active') throw new Error(`corpus version ${versionId} is ${row.status}; only the active version can record an eval pass this way`);
    if (hash !== row.content_hash) throw new Error('eval hash does not match the content hash');
    this.store(versionId, row, report, fingerprint, mode, cases);
  }

  async getActive(): Promise<ActiveVersion | null> {
    for (const [id, row] of this.versions) {
      if (row.status !== 'active') continue;
      const { content_hash, eval_fingerprint, eval_mode, eval_cases, eval_full_fingerprint } = row;
      return { id, content_hash, eval_fingerprint, eval_mode, eval_cases, eval_full_fingerprint };
    }
    return null;
  }

  async activate(versionId: string): Promise<void> {
    if (this.failActivate) throw this.failActivate;
    const row = this.row(versionId);
    // Mirrors activate_corpus_version: refuses an already-active version and one with neither a pass nor a skip.
    if (row.status === 'active') throw new Error(`corpus version ${versionId} is already active`);
    if (row.eval_passed_at === null && !row.skipped) throw new Error(`corpus version ${versionId} has no passing eval for its current content (and no recorded skip)`);
    for (const other of this.versions.values()) if (other.status === 'active') other.status = 'archived';
    row.status = 'active';
  }

  async activeVersionId(): Promise<string | null> {
    for (const [id, row] of this.versions) if (row.status === 'active') return id;
    return null;
  }

  async lastCitationRate(provider: string, model: string): Promise<CitationRate | null> {
    let latest: CitationRate | null = null;
    for (const [id, report] of this.reports) {
      const stored = report as { provider?: unknown; model?: unknown; citationRate?: unknown };
      const row = this.versions.get(id);
      if (!row?.eval_passed_at || stored.provider !== provider || stored.model !== model) continue;
      const rate = toCitationRate(stored.citationRate, row.eval_mode, row.eval_passed_at);
      if (rate && (latest === null || rate.passedAt >= latest.passedAt)) latest = rate;
    }
    return latest;
  }

  async listVersions(): Promise<VersionSummary[]> {
    // insertion order is creation order
    return [...this.versions].reverse().map(([id, row]) => ({ id, status: row.status, note: row.note, createdAt: '2026-11-27T00:00:00Z', evalMode: row.eval_mode }));
  }

  async deleteDraft(versionId: string): Promise<void> {
    if (this.failDeleteDraft) throw this.failDeleteDraft;
    if (this.row(versionId).status !== 'draft') throw new Error('only a draft can be deleted');
    this.versions.delete(versionId);
  }

  private draftFor(versionId: string, hash: string): Row {
    const row = this.row(versionId);
    if (row.status !== 'draft') throw new Error(`corpus version ${versionId} is ${row.status}; only a draft can record an eval pass or skip`);
    if (hash !== row.content_hash) throw new Error('eval hash does not match the content hash');
    return row;
  }

  private store(versionId: string, row: Row, report: unknown, fingerprint: string, mode: 'full' | 'partial', cases: string[]): void {
    this.reports.set(versionId, report);
    Object.assign(row, { eval_passed_at: new Date().toISOString(), eval_fingerprint: fingerprint, eval_mode: mode, eval_cases: [...cases] });
    if (mode === 'full') row.eval_full_fingerprint = fingerprint;
  }

  private row(versionId: string): Row {
    const row = this.versions.get(versionId);
    if (!row) throw new Error(`corpus version ${versionId} not found`);
    return row;
  }
}
