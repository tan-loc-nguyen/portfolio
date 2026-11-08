// `icons` regenerates public/icons.svg from app/ui/icons/icons.config.ts; `icons:check` (--check) writes nothing and
// exits 1 when the committed sprite is stale.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CUSTOM_ICONS, LIB_ICONS } from '../app/ui/icons/icons.config.ts';
import { buildSprite, fileReader } from '../app/ui/icons/sprite.ts';

const SPRITE = fileURLToPath(new URL('../public/icons.svg', import.meta.url));
const WEB = fileURLToPath(new URL('..', import.meta.url));

try {
  const fresh = buildSprite({ lib: LIB_ICONS, custom: CUSTOM_ICONS }, fileReader(WEB));
  if (process.argv.includes('--check')) {
    if (!existsSync(SPRITE) || readFileSync(SPRITE, 'utf8') !== fresh) {
      console.error('public/icons.svg is stale. Regenerate with `pnpm icons` and commit it.');
      process.exitCode = 1;
    } else {
      console.log('public/icons.svg is fresh');
    }
  } else {
    writeFileSync(SPRITE, fresh);
    console.log(`public/icons.svg: ${LIB_ICONS.length + CUSTOM_ICONS.length} icons`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
