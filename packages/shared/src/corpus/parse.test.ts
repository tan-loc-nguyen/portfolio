import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCorpusDir } from './parse-dir';
import { CorpusParseError, parseMarkdownDoc } from './parse';

const EXPERIENCE = `---
type: experience
title: Acme
company: Acme
role: Software Engineer
start: 2023-01
end: null
anchor: experience-acme
summary: Built the product search feature.
---
Longer detail that only the bot reads.

Second paragraph.
`;

describe('parseMarkdownDoc', () => {
  it('splits frontmatter and body; slug from file name', () => {
    const doc = parseMarkdownDoc('experience-acme.md', EXPERIENCE);
    expect(doc.slug).toBe('experience-acme');
    expect(doc.type).toBe('experience');
    expect(doc.title).toBe('Acme');
    expect(doc.url).toBeNull();
    expect(doc.frontmatter).toEqual({
      type: 'experience',
      title: 'Acme',
      company: 'Acme',
      role: 'Software Engineer',
      start: '2023-01',
      end: null,
      anchor: 'experience-acme',
      summary: 'Built the product search feature.',
    });
    expect(doc.body).toBe('Longer detail that only the bot reads.\n\nSecond paragraph.');
  });

  it('handles CRLF line endings and a byte order mark', () => {
    const doc = parseMarkdownDoc('experience-acme.md', `\uFEFF${EXPERIENCE.replaceAll('\n', '\r\n')}`);
    expect(doc.frontmatter).toMatchObject({ start: '2023-01', end: null });
    expect(doc.body).toBe('Longer detail that only the bot reads.\n\nSecond paragraph.');
  });

  it('takes the url of a project from its frontmatter', () => {
    const doc = parseMarkdownDoc(
      'project-notes.md',
      '---\ntype: project\ntitle: Notes\nsummary: A tiny app.\ntech: [React]\nurl: https://notes.example.com\norder: 1\nanchor: project-notes\n---\nBody.',
    );
    expect(doc.url).toBe('https://notes.example.com');
  });

  it('parses a how-i-work doc with no anchor', () => {
    const doc = parseMarkdownDoc('how-i-work.md', '---\ntype: how-i-work\ntitle: How I work\n---\nSmall PRs.');
    expect(doc.frontmatter).toEqual({ type: 'how-i-work', title: 'How I work' });
    expect(doc.body).toBe('Small PRs.');
  });

  it.each([
    ['no frontmatter', 'Just a body.', 'missing frontmatter'],
    ['unterminated frontmatter', '---\ntype: how-i-work\ntitle: x\nBody', 'closing'],
    ['invalid YAML', '---\ntype: [oops\n---\nBody', 'invalid YAML'],
    ['non-mapping frontmatter', '---\n- a\n- b\n---\nBody', 'mapping'],
    ['unknown type', '---\ntype: blog\ntitle: A post\n---\nBody', "unknown type 'blog'"],
    ['missing type', '---\ntitle: A post\n---\nBody', 'type'],
    ['schema violation', '---\ntype: experience\ntitle: Acme\nstart: 2024-05\nend: 2023-01\n---\nBody', 'company'],
  ])('throws a CorpusParseError naming the file: %s', (_name, raw, fragment) => {
    let thrown: unknown;
    try {
      parseMarkdownDoc('broken-doc.md', raw);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(CorpusParseError);
    expect((thrown as CorpusParseError).message).toContain('broken-doc.md');
    expect((thrown as CorpusParseError).message).toContain(fragment);
  });

  it('rejects a file name that is not .md', () => {
    expect(() => parseMarkdownDoc('notes.txt', EXPERIENCE)).toThrow(/notes\.txt/);
  });
});

describe('parseCorpusDir', () => {
  it('reads every .md file in a directory, sorted by file name, ignoring other files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'corpus-'));
    try {
      await writeFile(join(dir, 'b-how-i-work.md'), '---\ntype: how-i-work\ntitle: How\n---\nB');
      await writeFile(join(dir, 'a-how.md'), '---\ntype: how-i-work\ntitle: How 2\n---\nA');
      await writeFile(join(dir, 'README.txt'), 'ignored');
      await mkdir(join(dir, 'nested.md'));
      const docs = await parseCorpusDir(dir);
      expect(docs.map((d) => d.slug)).toEqual(['a-how', 'b-how-i-work']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('propagates a parse error that names the offending file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'corpus-'));
    try {
      await writeFile(join(dir, 'bad.md'), 'no frontmatter');
      await expect(parseCorpusDir(dir)).rejects.toThrow(/bad\.md/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
