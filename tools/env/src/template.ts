// Parses .env.example: `# [[section: id]]`, header lines `# NAME (required|optional, secret|public): ...`, then `NAME=` or `# NAME=`.

export const SECTION_IDS = ['function-runtime', 'web-build', 'ops-tools', 'local-dev', 'ci-only'] as const;
export type SectionId = (typeof SECTION_IDS)[number];

/** VITE_ names reach the browser. */
export const BROWSER_PREFIX = 'VITE_';
export const SECRET_LOOKING_NAME = /KEY|SECRET|TOKEN|SALT|PASSWORD|PRIVATE/;

/** Problem text for a secret-looking VITE_ name. */
export function browserNameProblem(name: string): string | undefined {
  return name.startsWith(BROWSER_PREFIX) && SECRET_LOOKING_NAME.test(name)
    ? `${name} is VITE_-prefixed (EXPOSED to the browser) but its name says secret (KEY/SECRET/TOKEN/SALT/PASSWORD/PRIVATE): never give a secret that prefix`
    : undefined;
}

export type TemplateVar = {
  name: string;
  section: string;
  required: boolean;
  secret: boolean;
  assignment: 'live' | 'commented' | 'none';
  value: string | undefined;
  line: number;
};

export type Template = {
  sections: { id: string; vars: TemplateVar[] }[];
  vars: TemplateVar[];
  problems: string[];
};

const SECTION = /^# \[\[section: ([a-z0-9-]+)\]\](?:\s.*)?$/;
const HEADER = /^# ([A-Z][A-Z0-9_]*) \((required|optional), (secret|public)\):/;
const ASSIGNMENT = /^(# ?)?([A-Z][A-Z0-9_]*)=(.*)$/;

export function parseTemplate(text: string): Template {
  const problems: string[] = [];
  const sections: Template['sections'] = [];
  const byName = new Map<string, TemplateVar>();
  let current: Template['sections'][number] | undefined;

  text.split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1;
    const marker = SECTION.exec(raw);
    if (marker) {
      const id = marker[1] as string;
      if (!(SECTION_IDS as readonly string[]).includes(id)) problems.push(`line ${line}: unknown section '${id}'`);
      if (sections.some((s) => s.id === id)) problems.push(`line ${line}: section '${id}' appears twice`);
      current = { id, vars: [] };
      sections.push(current);
      return;
    }
    const header = HEADER.exec(raw);
    if (header) {
      const name = header[1] as string;
      if (current === undefined) return void problems.push(`line ${line}: ${name} is documented outside any section`);
      if (byName.has(name)) return void problems.push(`line ${line}: ${name} is documented twice (list a shared variable once)`);
      const variable: TemplateVar = {
        name, section: current.id, required: header[2] === 'required', secret: header[3] === 'secret', assignment: 'none', value: undefined, line,
      };
      byName.set(name, variable);
      current.vars.push(variable);
      return;
    }
    const assign = ASSIGNMENT.exec(raw);
    if (assign) {
      const name = assign[2] as string;
      const value = assign[3] as string;
      const live = assign[1] === undefined;
      const variable = byName.get(name);
      if (variable === undefined) return void problems.push(`line ${line}: ${name} is assigned without a '# ${name} (required|optional, secret|public): ...' header above it`);
      if (variable.assignment !== 'none') return void problems.push(`line ${line}: ${name} is assigned twice`);
      if (live && value.trim() === '') problems.push(`line ${line}: blank assignment '${name}=' (comment optional variables out as '# ${name}=' instead)`);
      variable.assignment = live ? 'live' : 'commented';
      variable.value = value;
    }
  });

  for (const section of sections) {
    if (section.id === 'ci-only' && section.vars.length > 0) {
      problems.push(`section 'ci-only' must be comments only, but documents ${section.vars.map((v) => v.name).join(', ')}`);
    }
  }
  for (const variable of byName.values()) {
    const browser = browserNameProblem(variable.name);
    if (browser) problems.push(`line ${variable.line}: ${browser}`);
    if (variable.name.startsWith(BROWSER_PREFIX) && variable.secret) problems.push(`line ${variable.line}: ${variable.name} is VITE_-prefixed (EXPOSED to the browser) but marked secret`);
    if (variable.secret && variable.assignment === 'live') problems.push(`line ${variable.line}: ${variable.name} is a secret with a LIVE assignment: comment it out ('# ${variable.name}=<placeholder>')`);
    if (variable.assignment === 'none') problems.push(`line ${variable.line}: ${variable.name} is documented but has no assignment line ('# ${variable.name}=...' for optional or secret ones)`);
  }
  for (const id of SECTION_IDS) if (!sections.some((s) => s.id === id)) problems.push(`section '${id}' is missing`);
  return { sections, vars: [...byName.values()], problems };
}
