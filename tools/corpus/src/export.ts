import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stringify } from 'yaml';
import type { CorpusDoc } from '@portfolio/shared';
import type { CorpusDb } from './db';

// A slug becomes a file name: no separators, no leading dot.
const SAFE_SLUG = /^[^/\\.][^/\\]*$/;

/** Markdown file text for one doc: frontmatter (type and title first) + body. Re-imports to the same doc. */
export function renderDoc(doc: CorpusDoc): string {
  const { type, title, ...rest } = doc.frontmatter as Record<string, unknown>;
  // lineWidth 0: never fold long strings, so the YAML stays one value per line and round-trips exactly.
  const yaml = stringify({ type, title, ...rest }, { lineWidth: 0 });
  return `---\n${yaml}---\n${doc.body}\n`;
}

/** Writes every document of a version to `<outDir>/<slug>.md` (also the backup format, D17/D29). */
export async function exportCorpus(versionId: string, db: CorpusDb, outDir: string): Promise<void> {
  await db.getVersion(versionId); // throws "not found" for an unknown id
  const docs = await db.getDocs(versionId);
  if (docs.length === 0) throw new Error(`corpus version ${versionId} has no documents to export`);
  for (const doc of docs) {
    if (!SAFE_SLUG.test(doc.slug)) throw new Error(`unsafe slug '${doc.slug}': refusing to write it as a file name`);
  }

  await mkdir(outDir, { recursive: true });
  await Promise.all(docs.map((doc) => writeFile(join(outDir, `${doc.slug}.md`), renderDoc(doc), 'utf8')));
}
