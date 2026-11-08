// The icons the sprite (public/icons.svg) holds. After a change run `pnpm icons` and commit the sprite.
/** From the `pixelarticons` package (24x24 grid), resolved from node_modules/pixelarticons/svg/<name>.svg. */
export const LIB_ICONS = ['file-text', 'github', 'linkedin-2', 'mail'] as const;
/** Ours (16x16 grid), read from ./custom/<name>.svg and linted by sprite.ts. */
export const CUSTOM_ICONS = [] as const;

export const ICON_NAMES = [...LIB_ICONS, ...CUSTOM_ICONS] as const;
export type IconName = (typeof ICON_NAMES)[number];
