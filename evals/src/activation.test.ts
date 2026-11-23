// A failed eval never activates, whichever provider answered; a pass stores the citation rate with the version.
import type { CorpusDb } from '@portfolio/corpus-tools/db';
import { releaseDraft } from '@portfolio/corpus-tools/release';
import { CHAT_CONFIG } from '@portfolio/shared/chat';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeCorpusDb } from '../../tools/corpus/src/fake-db';
import { evalClients } from './clients';
import { runEvals } from './runner';
import { PRICES, citedStream, configOf, eventStream, exampleDocs, fakeProviders } from './testkit';

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('fetch', () => {
    throw new Error('a real network call');
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function release(provider: 'openai' | 'openrouter', fake: ReturnType<typeof fakeProviders>) {
  const db = new FakeCorpusDb();
  const id = await db.createDraft('t');
  await db.insertDocs(id, exampleDocs);
  const recorded = vi.spyOn(db, 'recordEvalPass');
  const activated = vi.spyOn(db, 'activate');
  const hook = vi.fn(async () => {});
  const config = configOf(provider, provider);
  const report = await releaseDraft(id, {
    db: db as CorpusDb,
    target: 'local',
    hook,
    log: () => {},
    runEvals: (docs, contentHash) =>
      runEvals({
        clients: evalClients({ chat: 'k', judge: 'k' }, config, fake.fetch),
        docs,
        cases: [{ id: 'a', category: 'fact', question: 'q', mustCite: true }],
        // the release gate accepts only the configured chat model
        model: CHAT_CONFIG.model,
        prices: PRICES,
        judge: config.judge,
        repeats: 3,
        contentHashOrFixture: contentHash,
        retryDelayMs: 0,
      }),
  });
  return { db, id, report, recorded, activated, hook };
}

describe.each(['openai', 'openrouter'] as const)('a release evaluated on %s', (provider) => {
  it('answers without a valid marker fail it: nothing is recorded or activated', async () => {
    const stream = citedStream(provider).replaceAll('erience-acme]', 'erience-nope]').replaceAll('[[profile]', '[[nobody]');
    const { report, recorded, activated, hook, db, id } = await release(provider, fakeProviders({ chat: () => eventStream(stream) }));
    expect(report).toMatchObject({ pass: false, citationRate: { cited: 0, expected: 3 } });
    expect(recorded).not.toHaveBeenCalled();
    expect(activated).not.toHaveBeenCalled();
    expect(hook).not.toHaveBeenCalled();
    expect((await db.getVersion(id)).status).toBe('draft');
  });

  it('a refused key fails it: nothing is recorded or activated', async () => {
    const refused = () => new Response('{"error":{"message":"bad key","type":"x"}}', { status: 401, headers: { 'content-type': 'application/json' } });
    const { report, recorded, activated, hook } = await release(provider, fakeProviders({ chat: refused }));
    expect(report.pass).toBe(false);
    expect(recorded).not.toHaveBeenCalled();
    expect(activated).not.toHaveBeenCalled();
    expect(hook).not.toHaveBeenCalled();
  });

  it('a pass stores the provider, the model and the citation rate in the report', async () => {
    const { report, recorded, activated } = await release(provider, fakeProviders());
    expect(report.pass).toBe(true);
    expect(activated).toHaveBeenCalledOnce();
    const stored = recorded.mock.calls[0]![2] as Record<string, unknown>;
    expect(JSON.parse(JSON.stringify(stored))).toMatchObject({ provider, model: CHAT_CONFIG.model, citationRate: { cited: 3, expected: 3 } });
  });
});
