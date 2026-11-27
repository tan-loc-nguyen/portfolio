// A context on the fake platforms whose hosted project has a live corpus in a chosen state. No build, database or eval is real.
import { createHash } from 'node:crypto';
import { FakeCorpusDb } from '@portfolio/corpus-tools/fake-db';
import { evalFingerprint } from '@portfolio/shared/chat';
import { writeState, type State } from '@portfolio/platform-tools/state';
import { platforms, PROJECT, REF, REPO, SITE, type PlatformOptions } from './testPlatforms';
import { fakeContext, fakeGit, ok, type FakeOptions } from './testkit';

const SET_FOR = { repo: REPO, ref: REF, projectId: PROJECT.projectId, siteUrl: SITE };
/** Set up, with the production secrets set for these same projects. */
export const SAVED: Partial<State> = { github: { repo: REPO }, supabase: { ref: REF, name: 'db', orgId: 'o1' }, vercel: PROJECT, siteUrl: SITE, secrets: { setFor: SET_FOR } };

/** `full`: evaluated for today's prompt. `stale`: a full pass for another prompt. */
export type LiveCorpus = 'full' | 'stale' | 'stale-partial' | 'skipped';

export async function liveCorpus(kind: LiveCorpus | 'none'): Promise<FakeCorpusDb> {
  const db = new FakeCorpusDb();
  if (kind === 'none') return db;
  const id = await db.createDraft('live');
  await db.insertDocs(id, [{ slug: 'profile', type: 'profile', title: 'P', url: null, frontmatter: {}, body: 'b' } as never]);
  const hash = (await db.getVersion(id)).content_hash as string;
  if (kind === 'skipped') await db.recordEvalSkip(id, hash);
  else {
    const fingerprint = kind === 'full' ? await evalFingerprint(hash) : createHash('sha256').update('another prompt').digest('hex');
    await db.recordEvalPass(id, hash, {}, fingerprint, 'full', ['a']);
  }
  await db.activate(id);
  if (kind === 'stale-partial') await db.recordActiveEvalPass(id, hash, createHash('sha256').update('partial').digest('hex'), {}, 'partial', ['attack-one', 'trap-one']);
  return db;
}

export type OnOptions = FakeOptions & { platform?: PlatformOptions; corpus?: LiveCorpus | 'none'; db?: FakeCorpusDb; state?: Partial<State> };

export async function onPlatforms({ platform, corpus = 'full', db: given, state = SAVED, ...rest }: OnOptions = {}) {
  const fake = platforms({ environment: true, ...platform });
  const db = given ?? (await liveCorpus(corpus));
  // origin is the saved repo, and its main holds what the clone has
  const { git } = fakeGit({ origin: `https://github.com/${REPO}.git` });
  const result = fakeContext({ run: fake.run, fetch: fake.fetch, corpusDb: () => db, node: async () => ok, git, ...rest });
  writeState(result.ctx.root, state);
  return { ...result, fake, db };
}

/** The output as it was when the first question that matches was asked. */
export function outputAtQuestion(result: { ctx: { ui: { confirm(message: string, initial: boolean): Promise<boolean> } }; output(): string }, question: RegExp): () => string {
  let seen = '';
  const confirm = result.ctx.ui.confirm;
  result.ctx.ui.confirm = async (message, initial) => {
    if (seen === '' && question.test(message)) seen = result.output();
    return confirm(message, initial);
  };
  return () => seen;
}
