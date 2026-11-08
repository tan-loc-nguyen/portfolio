// The icons the sprite (public/icons.svg) holds. After a change run `pnpm icons` and commit the sprite.
/** From the `pixelarticons` package (24x24 grid), resolved from node_modules/pixelarticons/svg/<name>.svg. */
export const LIB_ICONS = ['file-text', 'github', 'linkedin-2', 'mail', 'react', 'docker', 'linux', 'dog', 'database'] as const;
/** Ours, on the same 24x24 grid as the library's (2px pixels), read from ./custom/<name>.svg and linted by sprite.ts. */
export const CUSTOM_ICONS = ['claude', 'cognito', 'cplusplus', 'ecs', 'express', 'git', 'javascript', 'lambda', 'nextjs', 'nodejs', 'openai', 'postgresql', 'prisma', 'python', 'redis', 's3', 'sentry', 'supabase', 'typescript'] as const;

export const ICON_NAMES = [...LIB_ICONS, ...CUSTOM_ICONS] as const;
export type IconName = (typeof ICON_NAMES)[number];

export const isIconName = (name: string | undefined): name is IconName => (ICON_NAMES as readonly (string | undefined)[]).includes(name);
