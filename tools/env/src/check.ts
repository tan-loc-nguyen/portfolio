import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLATFORM_PROVIDED, REMOVED_NAMES, TOOLING_ONLY } from './names.ts';
import { mentions, scanUsage, sourceFiles } from './scan.ts';
import { BROWSER_PREFIX, browserNameProblem, parseTemplate, SECRET_LOOKING_NAME, type Template } from './template.ts';

type CheckResult = { errors: string[]; warnings: string[] };

function readTemplate(root: string): Template {
  return parseTemplate(readFileSync(join(root, '.env.example'), 'utf8'));
}

const SECRET_SHAPES: RegExp[] = [
  /sk-ant-(?!your)[A-Za-z0-9_-]{20,}/, // Anthropic key
  /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/, // JWT
  /sb_(?:secret|publishable)_[A-Za-z0-9_-]{10,}/, // Supabase key
  /:\/\/[^:/@\s<]+:(?!your-|<)[^@\s]+@/, // URL password
  /vercel\.com\/v1\/integrations\/deploy\/(?!your|<)[A-Za-z0-9_]{8,}/, // deploy hook
];

/** Line numbers of real-looking secrets. */
export function liveLookingSecretLines(text: string): number[] {
  return text.split(/\r?\n/).flatMap((line, i) => (SECRET_SHAPES.some((re) => re.test(line)) ? [i + 1] : []));
}

/** Template vs itself and the code; never reads .env.local. */
export function checkTemplate(root: string): CheckResult {
  const errors: string[] = [];
  const template = readTemplate(root);
  errors.push(...template.problems.map((p) => `.env.example: ${p}`));
  for (const v of template.vars) {
    if (SECRET_LOOKING_NAME.test(v.name) && v.value.trim() !== '') errors.push(`.env.example: line ${v.line}: ${v.name} must stay blank (a secret-looking name holds a value)`);
  }
  for (const line of liveLookingSecretLines(readFileSync(join(root, '.env.example'), 'utf8'))) {
    errors.push(`.env.example: line ${line} looks like a real secret (key, token or URL with a password): use an obvious placeholder`);
  }

  const usage = scanUsage(root, sourceFiles(root));
  const known = new Set(template.vars.map((v) => v.name));
  const allowed = new Set<string>([...PLATFORM_PROVIDED, ...TOOLING_ONLY, ...REMOVED_NAMES.map(([name]) => name)]);

  for (const [name, files] of [...usage.names].sort(([a], [b]) => a.localeCompare(b))) {
    if (!known.has(name) && !allowed.has(name)) {
      errors.push(`${name} is read in ${files.join(', ')} but is not documented in .env.example (add it, or allow-list it in tools/env/src/names.ts)`);
    }
  }
  for (const variable of template.vars) {
    if (!mentions(usage, variable.name)) errors.push(`${variable.name} is in .env.example but no code uses it (remove it)`);
  }
  return { errors, warnings: [] };
}

/** Valid names, plus line numbers (never content) of the rest. */
export function listKeys(text: string): { names: string[]; invalid: number[] } {
  const names: string[] = [];
  const invalid: number[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || line.startsWith('==')) return;
    const key = /^(?:export\s+)?([^=\s]*)\s*=/.exec(line)?.[1];
    if (key !== undefined && /^[A-Z][A-Z0-9_]*$/.test(key)) names.push(key);
    else invalid.push(i + 1);
  });
  return { names, invalid };
}

/** Production values were once kept in these. */
const OLD_PRODUCTION_FILES = ['.env.prod.local', 'supabase/functions/.env.prod'];

function checkLocalFile(root: string, rel: string, known: Set<string>): CheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { names, invalid } = listKeys(readFileSync(join(root, rel), 'utf8'));
  const present = new Set(names);
  for (const [name, advice] of REMOVED_NAMES) {
    if (present.has(name)) errors.push(`${rel} has ${name}, which was removed: ${advice}`);
  }
  for (const name of [...present].sort()) {
    const browser = browserNameProblem(name);
    if (browser) errors.push(`${rel}: ${browser}`);
  }
  const removed = new Set(REMOVED_NAMES.map(([name]) => name));
  const unknown = [...present].filter((name) => !known.has(name) && !removed.has(name)).sort();
  const exposed = unknown.filter((name) => name.startsWith(BROWSER_PREFIX) && !browserNameProblem(name));
  const ignored = unknown.filter((name) => !name.startsWith(BROWSER_PREFIX));
  if (exposed.length > 0) warnings.push(`${rel} has unknown VITE_ names that are EXPOSED to the browser bundle (Vite reads the root file): ${exposed.join(', ')}`);
  if (ignored.length > 0) warnings.push(`${rel} has names that .env.example does not know (ignored by the tooling): ${ignored.join(', ')}`);
  for (const line of invalid) warnings.push(`${rel}: invalid line ${line} (not NAME=value; its content is not shown)`);
  return { errors, warnings };
}

/** Old names, browser-exposed names, superseded files; names only. */
export function checkLocal(root: string): CheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (existsSync(join(root, '.env.local'))) {
    const result = checkLocalFile(root, '.env.local', new Set(readTemplate(root).vars.map((v) => v.name)));
    errors.push(...result.errors);
    warnings.push(...result.warnings);
  }
  for (const rel of OLD_PRODUCTION_FILES) {
    // only that it exists: it is never opened
    const path = join(root, rel);
    if (existsSync(path) || isSymlink(path)) warnings.push(`${rel} is no longer used and may still hold production secrets: delete it (they are set with \`npm run portfolio -- secrets\`)`);
  }
  for (const rel of ['apps/web/.env.local', 'apps/web/.env.example']) {
    const path = join(root, rel);
    if (existsSync(path) || isSymlink(path)) warnings.push(`${rel} still exists: it is superseded by the root .env.local / .env.example, move what you need there and delete it`);
  }
  return { errors, warnings };
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

export function runCheck(root: string, options: { templateOnly: boolean }): CheckResult {
  const template = checkTemplate(root);
  if (options.templateOnly) return template;
  const local = checkLocal(root);
  return { errors: [...template.errors, ...local.errors], warnings: [...template.warnings, ...local.warnings] };
}
