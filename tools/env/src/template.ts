// Parses .env.example: `# ====` blocks (title line, comments) per section, then `NAME=` (live = required) or `# NAME=` (optional).

/** Block title -> consumer id. */
export const SECTION_NAMES = {
  'FUNCTION RUNTIME': 'function-runtime',
  'WEB BUILD': 'web-build',
  'CI/CD': 'ci-cd',
  'LOCAL ONLY': 'local-only',
} as const satisfies Record<string, string>;
export const SECTION_IDS = Object.values(SECTION_NAMES);

/** VITE_ names reach the browser. */
export const BROWSER_PREFIX = 'VITE_';
export const SECRET_LOOKING_NAME = /KEY|SECRET|TOKEN|SALT|PASSWORD|PRIVATE|HOOK|DATABASE_URL/;

/** Problem text for a secret-looking VITE_ name. */
export function browserNameProblem(name: string): string | undefined {
  return name.startsWith(BROWSER_PREFIX) && SECRET_LOOKING_NAME.test(name)
    ? `${name} is VITE_-prefixed (EXPOSED to the browser) but its name says secret (KEY/SECRET/TOKEN/SALT/PASSWORD/PRIVATE/HOOK/DATABASE_URL): never give a secret that prefix`
    : undefined;
}

export type TemplateVar = {
  name: string;
  section: string;
  /** Live (uncommented) assignment; commented ones are optional. */
  required: boolean;
  value: string;
  line: number;
};

export type Template = {
  sections: { id: string; vars: TemplateVar[] }[];
  vars: TemplateVar[];
  problems: string[];
};

const RULE = /^# =+\s*$/;
const COMMENT = /^#(?: (.*))?$/;
const ASSIGNMENT = /^(# ?)?([A-Z][A-Z0-9_]*)=(.*)$/;

export function parseTemplate(text: string): Template {
  const problems: string[] = [];
  const sections: Template['sections'] = [];
  const byName = new Map<string, TemplateVar>();
  let current: Template['sections'][number] | undefined;
  let block: 'title' | 'body' | undefined; // inside a `# ====` block

  text.split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1;
    if (RULE.test(raw)) {
      block = block === undefined ? 'title' : undefined;
      return;
    }
    if (block === 'title') {
      const title = (COMMENT.exec(raw)?.[1] ?? '').trim();
      block = 'body';
      const id = (SECTION_NAMES as Record<string, string>)[title];
      if (id === undefined) {
        problems.push(`line ${line}: unknown section '${title}' (known: ${Object.keys(SECTION_NAMES).join(', ')})`);
        current = undefined;
        return;
      }
      if (sections.some((s) => s.id === id)) problems.push(`line ${line}: section '${title}' appears twice`);
      current = { id, vars: [] };
      sections.push(current);
      return;
    }
    if (block === 'body') return;
    const assign = ASSIGNMENT.exec(raw);
    if (!assign) return;
    const name = assign[2] as string;
    if (current === undefined) return void problems.push(`line ${line}: ${name} is outside a known section`);
    if (byName.has(name)) return void problems.push(`line ${line}: ${name} appears twice (list a shared variable once)`);
    const variable: TemplateVar = { name, section: current.id, required: assign[1] === undefined, value: assign[3] as string, line };
    byName.set(name, variable);
    current.vars.push(variable);
  });
  if (block !== undefined) problems.push('an unterminated `# ====` block (the closing rule is missing)');

  for (const variable of byName.values()) {
    const browser = browserNameProblem(variable.name);
    if (browser) problems.push(`line ${variable.line}: ${browser}`);
  }
  for (const [title, id] of Object.entries(SECTION_NAMES)) if (!sections.some((s) => s.id === id)) problems.push(`section '${title}' is missing`);
  return { sections, vars: [...byName.values()], problems };
}
