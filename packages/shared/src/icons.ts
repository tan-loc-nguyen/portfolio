/** Tech names that have a tag icon, and the icon id each uses (apps/web/app/ui/icons/icons.config.ts). Add a name here once its icon exists. */
export const TECH_ICONS: Readonly<Record<string, string>> = {
  TypeScript: 'typescript',
  JavaScript: 'javascript',
  Python: 'python',
  SQL: 'database',
  'C++': 'cplusplus',
  'Node.js': 'nodejs',
  Express: 'express',
  Prisma: 'prisma',
  PostgreSQL: 'postgresql',
  Redis: 'redis',
  Supabase: 'supabase',
  'OpenAI API': 'openai',
  'Claude API': 'claude',
  'Claude Code': 'claude',
  Codex: 'openai',
  'AWS ECS': 'ecs',
  'AWS Lambda': 'lambda',
  'AWS Cognito': 'cognito',
  'AWS S3': 's3',
  Docker: 'docker',
  'Unix/Linux': 'linux',
  Datadog: 'dog',
  'Git/GitHub': 'git',
  Sentry: 'sentry',
  React: 'react',
  'React Native': 'react',
  'Next.js': 'nextjs',
};

const BY_NAME = new Map(Object.entries(TECH_ICONS).map(([name, id]) => [name.toLowerCase(), id]));

/** The icon id of a skill tag: case-insensitive, exact on the trimmed text (so "Python (scripting only)" has none). */
export function techIconId(name: string): string | undefined {
  return BY_NAME.get(name.trim().toLowerCase());
}
