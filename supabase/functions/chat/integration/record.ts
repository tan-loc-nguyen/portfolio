// TEST ONLY (Task 6.4): `pnpm record:sse`. Starts the same rig as the integration suite and records what the REAL function
// streams for three scenarios into apps/web/e2e/fixtures/*.sse, which the web e2e tests (Task 8.2) replay.
//
// The files are the raw `data: <json>\n\n` frames exactly as the function wrote them (heartbeat comments left out: the fake
// model answers in milliseconds, so none is sent, and a replay needs none). Nothing in a frame is time dependent; to prove it
// every scenario is recorded twice in different sessions and the two recordings must be byte-identical or nothing is written.
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, chatFetch, dataFrames, randomIp, startHarness } from './harness.ts';
import type { Harness } from './harness.ts';

const OUT_DIR = join(REPO_ROOT, 'apps/web/e2e/fixtures');
const SESSION_MAX = 12; // LIMITS.sessionMax (not imported: this file runs under plain Node, see harness.ts)

async function frames(h: Harness, o: { sessionId?: string; ip?: string; message: string }): Promise<string> {
  const response = await chatFetch(h.functionUrl, o);
  if (response.status !== 200) throw new Error(`recording: the function answered HTTP ${response.status}`);
  return dataFrames(await response.text());
}

const recorders: Record<string, (h: Harness) => Promise<string>> = {
  'cited-answer': async (h) => {
    h.fake.script('cited');
    return frames(h, { message: "What was Alex's role at Acme?" });
  },
  handoff: async (h) => {
    h.fake.script('handoff');
    return frames(h, { message: 'Has Alex ever worked with Rust?' });
  },
  'session-limit': async (h) => {
    const sessionId = randomUUID();
    const ip = randomIp();
    h.fake.script(...Array<'text_only'>(SESSION_MAX).fill('text_only'));
    for (let n = 1; n <= SESSION_MAX; n++) await frames(h, { sessionId, ip, message: `Question ${n}` });
    return frames(h, { sessionId, ip, message: 'One more please' });
  },
};

async function main(): Promise<void> {
  const h = await startHarness({ log: (line) => console.info(`[record] ${line}`) });
  try {
    const recorded = new Map<string, string>();
    for (const [name, record] of Object.entries(recorders)) {
      const first = await record(h);
      const second = await record(h);
      if (first !== second) throw new Error(`recording '${name}' is not deterministic: two runs differ`);
      if (!first.includes('"type":"done"')) throw new Error(`recording '${name}' has no done event`);
      recorded.set(name, first);
    }
    mkdirSync(OUT_DIR, { recursive: true });
    for (const [name, text] of recorded) {
      writeFileSync(join(OUT_DIR, `${name}.sse`), text);
      console.info(`[record] wrote apps/web/e2e/fixtures/${name}.sse (${text.split('\n\n').length - 1} frames)`);
    }
  } finally {
    await h.stop();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
