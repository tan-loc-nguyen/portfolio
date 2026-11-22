import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { CorpusParseError, parseMarkdownDoc, techIconId, validateCorpus } from '@portfolio/shared';
import type { CorpusDoc } from '@portfolio/shared';
import { loadCases } from './cases.ts';
import { funFactsSourceProblems, readCitationMarkers, readFunFacts, readModelConfig, readSystemPrompt, readUiCopy, rel, type Problem } from './files.ts';
import { LAYOUT, PERSONAL_HINT, checksDir, corpusDir, type Layout } from './layout.ts';

/** Which data set is checked: the committed example (`pnpm test`, the build) or the owner's own (`release` needs its checks too). */
export type CheckMode = {
  data: 'example' | 'personal';
  /** A release: eval cases must be there. */
  release?: boolean;
  /** A release that runs only these categories: each needs a case (generic ones count), and no data checks directory is required. */
  categories?: readonly string[];
};
export type CheckResult = { errors: Problem[]; warnings: Problem[] };

// Content and data are plain text: no program may sit in them.
const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.sh', '.bash', '.zsh', '.py', '.rb', '.pl', '.php', '.ps1', '.bat', '.cmd']);

function codeFiles(l: Layout, dir: string): Problem[] {
  if (!existsSync(dir)) return [];
  const found: Problem[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && CODE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      found.push(`${rel(l, join(entry.parentPath, entry.name))} is a code file: content/ and data/ hold text (md, yaml, json) only; move the logic into apps/, packages/ or tools/`);
    }
  }
  return found;
}

function parseDocs(l: Layout, dir: string): { docs: CorpusDoc[]; problems: Problem[] } {
  const docs: CorpusDoc[] = [];
  const problems: Problem[] = [];
  const names = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => e.name).sort();
  for (const name of names) {
    try {
      docs.push(parseMarkdownDoc(name, readFileSync(join(dir, name), 'utf8')));
    } catch (error) {
      const message = error instanceof CorpusParseError ? error.message.replace(`${name}:`, '').trim() : String(error);
      const plain = message.replace(/\n\s*- /g, '; ').replace(/^- /, '').replace(/: Invalid input: expected [^;]+, received undefined/g, ': is required');
      problems.push(`${rel(l, join(dir, name))}: ${plain}`);
    }
  }
  return { docs, problems };
}

/** The corpus of one data set: every file parses, the whole set is valid, and it has a profile plus at least one other document. */
export function checkCorpus(l: Layout, dataDir: string): { docs: CorpusDoc[]; problems: Problem[] } {
  const dir = corpusDir(dataDir);
  const hint = dataDir === l.personal ? ` ${PERSONAL_HINT}` : '';
  if (!existsSync(dir)) return { docs: [], problems: [`${rel(l, dir)}/ is missing: it holds your documents, starting with profile.md.${hint}`] };
  const { docs, problems } = parseDocs(l, dir);
  if (!existsSync(join(dir, 'profile.md'))) {
    problems.push(`${rel(l, dir)}/profile.md is missing: it holds the name, tagline, email, links and 1 to 3 example questions the site and the assistant need. Start from data/example/corpus/profile.md.`);
  } else if (problems.length === 0) {
    // the rules that span documents; a file that does not parse is already reported above
    const checked = validateCorpus(docs);
    if (!checked.ok) for (const e of checked.errors) problems.push(e.slug === '(corpus)' ? `${rel(l, dir)}/: ${e.message}` : `${rel(l, dir)}/${e.slug}.md: ${e.message}`);
  }
  if (docs.filter((d) => d.type !== 'profile').length === 0 && problems.length === 0) {
    problems.push(`${rel(l, dir)}/ needs at least one document besides profile.md (type experience, skills, project or how-i-work)`);
  }
  return { docs, problems };
}

/** A skills group where only some tags have an icon looks unfinished on the page: warn (add icons to all or none). */
function mixedIconGroups(l: Layout, dataDir: string, docs: CorpusDoc[]): Problem[] {
  return docs.flatMap((doc) => {
    if (doc.frontmatter.type !== 'skills') return [];
    return doc.frontmatter.groups.flatMap((group) => {
      const without = group.items.filter((item) => techIconId(item) === undefined);
      if (without.length === 0 || without.length === group.items.length) return [];
      return [`${rel(l, corpusDir(dataDir))}/${doc.slug}.md: mixed icon group "${group.name}": ${without.join(', ')} ha${without.length === 1 ? 's' : 've'} no icon while the other tags do. Give every tag in a group an icon, or none.`];
    });
  });
}

function missingCategories(l: Layout, dataDir: string, own: boolean, categories: readonly string[]): Problem[] {
  const cases = loadCases(own ? [l.genericChecks, checksDir(dataDir)] : [l.genericChecks]);
  const missing = categories.filter((category) => !cases.some((c) => c.category === category));
  if (missing.length === 0) return [];
  return [`no eval case for the picked categor${missing.length === 1 ? 'y' : 'ies'}: ${missing.join(', ')} (add cases under ${rel(l, checksDir(dataDir))}/, or pick other categories)`];
}

function checkChecks(l: Layout, dataDir: string, docs: CorpusDoc[], required: boolean, categories?: readonly string[]): CheckResult {
  const dir = checksDir(dataDir);
  const where = `${rel(l, dir)}/`;
  const hasFiles = existsSync(dir) && readdirSync(dir).some((n) => n.endsWith('.yaml'));
  if (!hasFiles) {
    if (categories !== undefined) {
      try {
        return { errors: missingCategories(l, dataDir, false, categories), warnings: [] };
      } catch (error) {
        return { errors: [error instanceof Error ? error.message : String(error)], warnings: [] };
      }
    }
    const message = `${where} has no .yaml eval case file: \`pnpm corpus release\` runs these cases against your corpus before it goes live. Start from data/example/checks/.`;
    return required ? { errors: [message], warnings: [] } : { errors: [], warnings: [message] };
  }
  try {
    const cases = loadCases([l.genericChecks, dir]);
    const slugs = new Set(docs.map((d) => d.slug));
    const errors = cases.flatMap((c) => (c.withoutDocs ?? []).filter((s) => docs.length > 0 && !slugs.has(s)).map((s) => `${where}: case "${c.id}": withoutDocs names "${s}", which is not a document of the corpus`));
    if (categories !== undefined) errors.push(...missingCategories(l, dataDir, true, categories));
    return { errors, warnings: [] };
  } catch (error) {
    return { errors: [error instanceof Error ? error.message : String(error)], warnings: [] };
  }
}

/** Everything `pnpm content:check` verifies; also what `content:build` and `pnpm test` run for content/ and data/example. */
export function checkContent(l: Layout = LAYOUT, mode: CheckMode): CheckResult {
  const errors: Problem[] = [];
  const warnings: Problem[] = [];

  const prompt = readSystemPrompt(l);
  if (!prompt.ok) errors.push(...prompt.problems);
  const markers = readCitationMarkers(l);
  if (!markers.ok) errors.push(...markers.problems);
  const ui = readUiCopy(l);
  if (!ui.ok) errors.push(...ui.problems);
  const model = readModelConfig(l);
  if (!model.ok) errors.push(...model.problems);
  const facts = readFunFacts(l);
  if (!facts.ok) errors.push(...facts.problems);
  else errors.push(...funFactsSourceProblems(l, facts.value.length));
  try {
    loadCases([l.genericChecks]);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }

  const dataDir = mode.data === 'example' ? l.example : l.personal;
  const personal = mode.data === 'personal';
  errors.push(...codeFiles(l, l.content), ...codeFiles(l, l.example), ...(personal ? codeFiles(l, l.personal) : []));
  if (personal && !existsSync(l.personal)) {
    errors.push(`${rel(l, l.personal)}/ is missing. ${PERSONAL_HINT}`);
    return { errors, warnings };
  }

  const corpus = checkCorpus(l, dataDir);
  errors.push(...corpus.problems);
  warnings.push(...mixedIconGroups(l, dataDir, corpus.docs));
  const checks = checkChecks(l, dataDir, corpus.docs, !personal || mode.release === true, mode.categories);
  errors.push(...checks.errors);
  warnings.push(...checks.warnings);
  return { errors, warnings };
}
