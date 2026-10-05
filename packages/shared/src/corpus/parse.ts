// Runtime-neutral: must also run on Deno, so no `node:` imports. Reading a directory lives in parse-dir.ts.
import { parse as parseYaml } from 'yaml';
import { checkFrontmatter, isDocType, unknownTypeMessage, type CorpusDoc } from './schema';

export class CorpusParseError extends Error {
  readonly fileName: string;

  constructor(fileName: string, problems: string | string[]) {
    const list = typeof problems === 'string' ? [problems] : problems;
    super(list.length === 1 ? `${fileName}: ${list[0]}` : `${fileName}:\n${list.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'CorpusParseError';
    this.fileName = fileName;
  }
}

function splitFrontmatter(fileName: string, raw: string): { yamlText: string; body: string } {
  const lines = raw.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n').split('\n');
  if (lines[0]?.trimEnd() !== '---') {
    throw new CorpusParseError(fileName, "missing frontmatter (the file must start with a '---' line)");
  }
  const close = lines.findIndex((line, i) => i > 0 && line.trimEnd() === '---');
  if (close === -1) {
    throw new CorpusParseError(fileName, "frontmatter has no closing '---' line");
  }
  return { yamlText: lines.slice(1, close).join('\n'), body: lines.slice(close + 1).join('\n').trim() };
}

/** Parses one markdown file (frontmatter + body) into a validated doc. Throws CorpusParseError naming the file. */
export function parseMarkdownDoc(fileName: string, raw: string): CorpusDoc {
  if (!fileName.endsWith('.md') || fileName.length === 3) {
    throw new CorpusParseError(fileName, 'expected a markdown file name ending in .md');
  }
  const slug = fileName.slice(0, -3);
  const { yamlText, body } = splitFrontmatter(fileName, raw);

  let data: unknown;
  try {
    data = parseYaml(yamlText);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new CorpusParseError(fileName, `invalid YAML in frontmatter: ${reason}`);
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new CorpusParseError(fileName, 'frontmatter must be a YAML mapping of keys to values');
  }

  const type = (data as Record<string, unknown>)['type'];
  if (type === undefined) {
    throw new CorpusParseError(fileName, "frontmatter is missing 'type'");
  }
  if (!isDocType(type)) {
    throw new CorpusParseError(fileName, unknownTypeMessage(type));
  }
  const checked = checkFrontmatter(type, data);
  if (!checked.ok) {
    throw new CorpusParseError(fileName, checked.messages);
  }

  const { frontmatter } = checked;
  return {
    slug,
    type,
    title: frontmatter.title,
    url: frontmatter.type === 'project' ? (frontmatter.url ?? null) : null,
    frontmatter,
    body,
  };
}
