// Parses .env.example, a flat list: `NAME=` (live = required) or `# NAME=` (optional); other comments are ignored.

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
  /** Live (uncommented) assignment; commented ones are optional. */
  required: boolean;
  value: string;
  line: number;
};

export type Template = {
  vars: TemplateVar[];
  problems: string[];
};

const ASSIGNMENT = /^(# ?)?([A-Z][A-Z0-9_]*)=(.*)$/;

export function parseTemplate(text: string): Template {
  const problems: string[] = [];
  const byName = new Map<string, TemplateVar>();

  text.split(/\r?\n/).forEach((raw, index) => {
    const assign = ASSIGNMENT.exec(raw);
    if (!assign) return;
    const name = assign[2] as string;
    const line = index + 1;
    if (byName.has(name)) return void problems.push(`line ${line}: ${name} appears twice (list a variable once)`);
    byName.set(name, { name, required: assign[1] === undefined, value: assign[3] as string, line });
  });

  for (const variable of byName.values()) {
    const browser = browserNameProblem(variable.name);
    if (browser) problems.push(`line ${variable.line}: ${browser}`);
  }
  return { vars: [...byName.values()], problems };
}
