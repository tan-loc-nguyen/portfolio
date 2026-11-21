// Spec 7.5: the database records full, partial or skipped, and only a full pass counts for the deploy fingerprint.
import { beforeEach, describe, expect, it } from 'vitest';
import type { CorpusDoc } from '@portfolio/shared';
import { evalFingerprint } from '@portfolio/shared/chat';
import { FakeCorpusDb } from './fake-db';
import { checkFingerprint } from './fingerprint';

const doc = { slug: 'profile', type: 'profile', title: 'P', url: null, frontmatter: {}, body: 'b' } as unknown as CorpusDoc;
let db: FakeCorpusDb;

async function draft(): Promise<{ id: string; hash: string }> {
  const id = await db.createDraft('t');
  await db.insertDocs(id, [doc]);
  return { id, hash: (await db.getVersion(id)).content_hash as string };
}

beforeEach(() => {
  db = new FakeCorpusDb();
});

describe('eval modes through CorpusDb', () => {
  it('skip record makes a draft ready without eval_passed_at, and activate accepts it', async () => {
    const { id, hash } = await draft();
    await db.recordEvalSkip(id, hash);
    expect(await db.getVersion(id)).toMatchObject({ status: 'ready', eval_passed_at: null, eval_fingerprint: null });
    await db.activate(id);
    expect(await db.getActive()).toMatchObject({ id, eval_mode: 'skipped', eval_cases: [], eval_full_fingerprint: null });
  });

  it('a skip with a stale hash, or on a version that is not a draft, is refused', async () => {
    const { id, hash } = await draft();
    await expect(db.recordEvalSkip(id, 'stale')).rejects.toThrow(/does not match/);
    await db.recordEvalSkip(id, hash);
    await expect(db.recordEvalSkip(id, hash)).rejects.toThrow(/only a draft/);
  });

  it('activate refuses a version with no record', async () => {
    const { id } = await draft();
    await expect(db.activate(id)).rejects.toThrow(/no passing eval/);
  });

  it('a partial pass does not write the full fingerprint, and a partial recheck keeps the last full one', async () => {
    const { id, hash } = await draft();
    await db.recordEvalPass(id, hash, {}, 'a'.repeat(64), 'partial', ['a']);
    await db.activate(id);
    expect(await db.getActive()).toMatchObject({ eval_mode: 'partial', eval_cases: ['a'], eval_full_fingerprint: null });
    await db.recordActiveEvalPass(id, hash, 'b'.repeat(64), {}, 'full', ['a', 'b']);
    await db.recordActiveEvalPass(id, hash, 'c'.repeat(64), {}, 'partial', ['b']);
    expect(await db.getActive()).toMatchObject({ eval_mode: 'partial', eval_cases: ['b'], eval_full_fingerprint: 'b'.repeat(64) });
  });

  it('a pass must list its cases', async () => {
    const { id, hash } = await draft();
    await expect(db.recordEvalPass(id, hash, {}, 'a'.repeat(64), 'partial', [])).rejects.toThrow(/case/);
  });
});

describe('checkFingerprint reports skipped and partial', () => {
  async function active(record: (id: string, hash: string) => Promise<void>) {
    const { id, hash } = await draft();
    await record(id, hash);
    await db.activate(id);
    return { id, hash };
  }

  it('a skipped version is not ok and says evals were skipped', async () => {
    await active((id, hash) => db.recordEvalSkip(id, hash));
    expect(await checkFingerprint(db, 'local')).toMatchObject({ ok: false, mode: 'skipped', reason: expect.stringMatching(/skipped/) });
  });

  it('a partial-only version is not ok, even with the current fingerprint on the partial run', async () => {
    await active(async (id, hash) => db.recordEvalPass(id, hash, {}, await evalFingerprint(hash), 'partial', ['a']));
    expect(await checkFingerprint(db, 'local')).toMatchObject({ ok: false, mode: 'partial', reason: expect.stringMatching(/only some cases/) });
  });

  it('a full pass on the current prompt and model is ok, and stays ok after a later partial recheck', async () => {
    const { id, hash } = await active(async (i, h) => db.recordEvalPass(i, h, {}, await evalFingerprint(h), 'full', ['a']));
    expect(await checkFingerprint(db, 'local')).toEqual({ ok: true, mode: 'full' });
    await db.recordActiveEvalPass(id, hash, await evalFingerprint(hash), {}, 'partial', ['a']);
    expect(await checkFingerprint(db, 'local')).toEqual({ ok: true, mode: 'partial' });
  });

  it('with no active version the mode is null', async () => {
    expect(await checkFingerprint(db, 'local')).toMatchObject({ ok: false, mode: null });
  });
});
