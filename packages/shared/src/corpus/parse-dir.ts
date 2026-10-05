// Node-only (exported as '@portfolio/shared/node'). Kept apart from parse.ts so the main entry stays runtime-neutral.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseMarkdownDoc } from './parse';
import type { CorpusDoc } from './schema';

/** Reads every `*.md` file directly inside `dir` (sorted by file name) and parses it. */
export async function parseCorpusDir(dir: string): Promise<CorpusDoc[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const fileNames = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name)
    .sort();
  return Promise.all(fileNames.map(async (fileName) => parseMarkdownDoc(fileName, await readFile(join(dir, fileName), 'utf8'))));
}
