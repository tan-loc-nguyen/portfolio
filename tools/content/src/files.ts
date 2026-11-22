import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, relative, sep } from 'node:path';
import { PROMPT_PLACEHOLDERS, placeholderProblems } from '@portfolio/shared';
import type { ModelConfig } from '@portfolio/shared';
import { parse } from 'yaml';
import type { z } from 'zod';
import { FunFactsSchema } from './funFacts.ts';
import type { Layout } from './layout.ts';
import { parseModelConfig } from './model.ts';
import { UiCopySchema, type UiCopy } from './uiCopy.ts';

export type Problem = string;

/** Repo-relative, with `/` on every OS. */
export const rel = (l: Layout, path: string): string => relative(l.root, path).split(sep).join('/');

function issues(error: z.ZodError): string[] {
  return error.issues.map((i) => (i.path.length > 0 ? `${i.path.join('.')}: ${i.message}` : i.message));
}

/** One content file: its parsed value, or the problems with it (a missing file is a problem too). */
type Read<T> = { ok: true; value: T } | { ok: false; problems: Problem[] };

function readText(l: Layout, path: string): Read<string> {
  if (!existsSync(path)) return { ok: false, problems: [`${rel(l, path)} is missing (restore it from git: it is committed)`] };
  return { ok: true, value: readFileSync(path, 'utf8') };
}

/** Prompt text: the file without its one trailing newline, with only known placeholders. */
function readPrompt(l: Layout, path: string, more: (text: string) => Problem[] = () => []): Read<string> {
  const file = readText(l, path);
  if (!file.ok) return file;
  const text = file.value.replace(/\n$/, '');
  const problems = [...(text.trim() === '' ? ['is empty'] : more(text)), ...placeholderProblems(text, PROMPT_PLACEHOLDERS)].map((p) => `${rel(l, path)}: ${p}`);
  return problems.length > 0 ? { ok: false, problems } : { ok: true, value: text };
}

export const readSystemPrompt = (l: Layout): Read<string> => readPrompt(l, l.systemPrompt);

/** The instructions for providers that cite with markers: without the syntax, every answer of theirs would be uncited. */
export const readCitationMarkers = (l: Layout): Read<string> =>
  readPrompt(l, l.citationMarkers, (text) => (/\[\[[^[\]\s]+\]\]/.test(text) ? [] : ['must show the marker syntax, for example [[slug-of-the-document]]']));

export function readModelConfig(l: Layout): Read<ModelConfig> {
  const file = readText(l, l.modelConfig);
  if (!file.ok) return file;
  const parsed = parseModelConfig(file.value);
  return parsed.ok ? parsed : { ok: false, problems: parsed.problems.map((p) => `${rel(l, l.modelConfig)}: ${p}`) };
}

export function readUiCopy(l: Layout): Read<UiCopy> {
  const file = readText(l, l.uiCopy);
  if (!file.ok) return file;
  let data: unknown;
  try {
    data = parse(file.value);
  } catch (error) {
    return { ok: false, problems: [`${rel(l, l.uiCopy)}: invalid YAML: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const parsed = UiCopySchema.safeParse(data);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, problems: issues(parsed.error).map((p) => `${rel(l, l.uiCopy)}: ${p}`) };
}

export function readFunFacts(l: Layout): Read<string[]> {
  const file = readText(l, l.funFacts);
  if (!file.ok) return file;
  let data: unknown;
  try {
    data = JSON.parse(file.value);
  } catch (error) {
    return { ok: false, problems: [`${rel(l, l.funFacts)}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const parsed = FunFactsSchema.safeParse(data);
  if (!parsed.success) return { ok: false, problems: issues(parsed.error).map((p) => `${rel(l, l.funFacts)}: ${p}`) };
  return { ok: true, value: parsed.data };
}

/** One numbered source line per fact, each with a URL (the companion file is for the owner's review, nothing imports it). */
export function funFactsSourceProblems(l: Layout, factCount: number): Problem[] {
  const file = readText(l, l.funFactsSources);
  if (!file.ok) return file.problems;
  const lines = file.value.split('\n').filter((line) => /^\d+\. /.test(line));
  const problems: Problem[] = [];
  if (lines.length !== factCount) problems.push(`${rel(l, l.funFactsSources)}: ${lines.length} numbered source line(s) for ${factCount} fact(s): each fact needs one, in the same order`);
  lines.forEach((line, i) => {
    if (!line.startsWith(`${i + 1}. `)) problems.push(`${rel(l, l.funFactsSources)}: line ${i + 1} must start with "${i + 1}. "`);
    else if (!/https:\/\//.test(line)) problems.push(`${rel(l, l.funFactsSources)}: source ${i + 1} needs a URL`);
  });
  return problems;
}

/** Writes `text` only when it differs (so watchers and builds see no change), through a temp file so a reader never sees half of it. */
export function writeIfChanged(path: string, text: string): boolean {
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return false;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
  return true;
}
