import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { PLATFORM_PROVIDED, REMOVED_NAMES, TOOLING_ONLY } from './names.ts';
import { mentions, scanUsage, sourceFiles } from './scan.ts';
import { parseTemplate, type Template } from './template.ts';

export type CheckResult = { errors: string[]; warnings: string[] };

export function readTemplate(root: string): Template {
  return parseTemplate(readFileSync(join(root, '.env.example'), 'utf8'));
}

/** The committed template against itself and against the code. Never touches `.env.local`. */
export function checkTemplate(root: string): CheckResult {
  const errors: string[] = [];
  const template = readTemplate(root);
  errors.push(...template.problems.map((p) => `.env.example: ${p}`));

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

/** Names only, never values. Reports old names and superseded files of an existing root `.env.local`. */
export function checkLocal(root: string): CheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const local = join(root, '.env.local');
  if (existsSync(local)) {
    const present = new Set(Object.keys(parseEnv(readFileSync(local, 'utf8'))));
    for (const [name, advice] of REMOVED_NAMES) {
      if (present.has(name)) errors.push(`.env.local has ${name}, which was removed: ${advice}`);
    }
    const template = readTemplate(root);
    const known = new Set(template.vars.map((v) => v.name));
    const removed = new Set(REMOVED_NAMES.map(([name]) => name));
    const unknown = [...present].filter((name) => !known.has(name) && !removed.has(name)).sort();
    if (unknown.length > 0) warnings.push(`.env.local has names that .env.example does not know (ignored by the tooling): ${unknown.join(', ')}`);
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
