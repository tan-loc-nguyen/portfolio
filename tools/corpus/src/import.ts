import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { CorpusParseError, parseMarkdownDoc, validateCorpus, type CorpusDoc, type CorpusError } from '@portfolio/shared';
import type { CorpusDb } from './db';

export class CorpusImportError extends Error {
  readonly errors: CorpusError[];

  constructor(errors: CorpusError[]) {
    super(`The corpus is invalid; nothing was imported:\n${errors.map((e) => `  - ${e.slug}: ${e.message}`).join('\n')}`);
    this.name = 'CorpusImportError';
    this.errors = errors;
  }
}

/** Splits a CorpusParseError ("<file>: msg" or "<file>:\n  - msg\n  - msg") into one entry per problem. */
function parseProblems(fileName: string, error: unknown): CorpusError[] {
  const slug = fileName.endsWith('.md') ? fileName.slice(0, -3) : fileName;
  if (!(error instanceof CorpusParseError)) throw error;
  const detail = error.message.slice(fileName.length + 1).trim();
  const messages = detail.startsWith('- ') ? detail.split('\n').map((line) => line.replace(/^\s*- /, '')) : [detail];
  return messages.map((message) => ({ slug, message }));
}

/**
 * Parses and validates every `*.md` file directly inside `dir`. Collects the problems of ALL files
 * (parseCorpusDir stops at the first bad file), then runs the cross-document rules.
 */
export async function loadCorpusDir(dir: string): Promise<CorpusDoc[]> {
  const fileNames = (await readdir(dir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name)
    .sort();

  const docs: CorpusDoc[] = [];
  const errors: CorpusError[] = [];
  for (const fileName of fileNames) {
    try {
      docs.push(parseMarkdownDoc(fileName, await readFile(join(dir, fileName), 'utf8')));
    } catch (error) {
      errors.push(...parseProblems(fileName, error));
    }
  }
  if (errors.length > 0) throw new CorpusImportError(errors);

  const validation = validateCorpus(docs);
  if (!validation.ok) throw new CorpusImportError(validation.errors);
  return docs;
}

/**
 * Validates `dir` (before any database write), then createDraft -> insertDocs. The content hash is read
 * back from the database, which computes it. `beforeWrite` runs after validation and before the first write.
 */
export async function importCorpus(
  dir: string,
  db: CorpusDb,
  note: string,
  beforeWrite?: (docs: CorpusDoc[]) => void,
): Promise<{ versionId: string; contentHash: string }> {
  const docs = await loadCorpusDir(dir);
  beforeWrite?.(docs);

  const versionId = await db.createDraft(note);
  try {
    await db.insertDocs(versionId, docs);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    try {
      await db.deleteDraft(versionId);
    } catch (cleanup) {
      const cleanupReason = cleanup instanceof Error ? cleanup.message : String(cleanup);
      throw new Error(
        `Import failed while inserting documents: ${reason}. The draft could not be removed (${cleanupReason}); ` +
          `delete the incomplete draft ${versionId} before importing again.`,
        { cause: cleanup },
      );
    }
    throw new Error(`Import failed while inserting documents: ${reason}. The empty draft was removed; nothing was imported.`, { cause: error });
  }

  const { content_hash } = await db.getVersion(versionId);
  if (content_hash === null) {
    throw new Error(`Draft ${versionId} has no content hash after the import; check the database before using it.`);
  }
  return { versionId, contentHash: content_hash };
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** True only for a parseable URL whose host is the local machine. Missing or unparseable means not local. */
export function isLocalUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

// RFC 2606 reserved example domains: fictional content only.
const PLACEHOLDER_EMAIL = /@(?:[a-z0-9-]+\.)*example\.(?:com|net|org)$/i;

/**
 * D29: fixture (fictional) content must never be imported into a real database. Refuses a directory under
 * `evals/fixtures`, or any corpus whose profile email is on an example domain, unless the target is local.
 */
export function assertImportAllowed(dir: string, docs: readonly CorpusDoc[], supabaseUrl: string | undefined): void {
  const reasons: string[] = [];

  const parts = resolve(dir).split(/[\\/]/);
  if (parts.some((part, i) => part === 'evals' && parts[i + 1] === 'fixtures')) {
    reasons.push('the directory is under evals/fixtures');
  }
  for (const doc of docs) {
    if (doc.frontmatter.type === 'profile' && PLACEHOLDER_EMAIL.test(doc.frontmatter.email)) {
      reasons.push('the profile email is on example.com (placeholder content)');
    }
  }

  if (reasons.length > 0 && !isLocalUrl(supabaseUrl)) {
    throw new Error(
      `Refusing to import fixture content into a non-local database: ${reasons.join('; ')}. ` +
        'Fixtures are fictional and must never reach production (D29). Point SUPABASE_URL at the local stack (localhost / 127.0.0.1), ' +
        'or import your real corpus directory instead.',
    );
  }
}
