// Parser for the root `.env.example`. The file is organised by consumer: `# [[section: <id>]]` markers start a section, and
// each variable is documented by a header line `# NAME (required|optional, secret|public): meaning` followed (further down)
// by its assignment, live (`NAME=value`) or commented out (`# NAME=value`). Everything else is prose.

export const SECTION_IDS = ['function-runtime', 'web-build', 'ops-tools', 'local-dev', 'ci-only'] as const;
export type SectionId = (typeof SECTION_IDS)[number];

export type TemplateVar = {
  name: string;
  section: string;
  required: boolean;
  secret: boolean;
  /** `live` = `NAME=value`, `commented` = `# NAME=value`, `none` = documented but never assigned. */
  assignment: 'live' | 'commented' | 'none';
  /** The text after `=` of the assignment (placeholder or example), when there is one. */
  value: string | undefined;
  line: number;
};

export type Template = {
  sections: { id: string; vars: TemplateVar[] }[];
  vars: TemplateVar[];
  /** Structural problems of the file itself (never contains a value). */
  problems: string[];
};

const SECTION = /^# \[\[section: ([a-z0-9-]+)\]\]\s*$/;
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
    if (variable.assignment === 'none') problems.push(`line ${variable.line}: ${variable.name} is documented but has no assignment line ('# ${variable.name}=...' for optional or secret ones)`);
  }
  for (const id of SECTION_IDS) if (!sections.some((s) => s.id === id)) problems.push(`section '${id}' is missing`);
  return { sections, vars: [...byName.values()], problems };
}
