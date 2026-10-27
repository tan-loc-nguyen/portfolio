// Pixel maps for the game (Task 9.4, D31): the slime frames, the castle, the collectible gem and the firework bursts.
// Every map is an array of equal-length strings; '.' is transparent and every other character names a design TOKEN
// (PALETTE below), resolved at runtime from the page's CSS variables. There are no colour literals in this file: the
// colours live in theme/tokens.css only (D23), so both themes and forced-colors handling stay in one place.
//
// The slime is the round blue blob of the brainstorm mockup (no ears, no legs, nothing like the Claude mascot): 16 x 11
// sprite pixels, drawn at SPRITE_SCALE = 3, so it fills the physics box (SLIME.w x SLIME.h = 48 x 33) exactly.
import { pixelRuns, SLIME_IDLE, type PixelRun } from './entry/slimeIdle';

/** One sprite pixel is this many CSS px (D31: x3 to x4; x3 makes the idle frame exactly the 48 x 33 collision box). */
export const SPRITE_SCALE = 3;

export type SpriteMap = readonly string[];

/** Palette character -> the CSS custom property (token) that holds its colour. */
export const PALETTE: Readonly<Record<string, string>> = {
  // slime (tokens.css, D31)
  o: '--slime-outline',
  b: '--slime-body',
  l: '--slime-shade',
  h: '--slime-highlight',
  e: '--slime-eye',
  // the world: page ink, line and panel colours, and the accent
  k: '--fg-strong',
  w: '--bg2',
  s: '--line',
  a: '--accent',
};

const idle = SLIME_IDLE;

export const SLIME_FRAMES = {
  idle,
  /** Second frame of the idle bob: one body row less (a squash), feet on the same ground. */
  idleBob: idle.filter((_, i) => i !== 4),
  /** Stretched, in the air. */
  jump: [
    '......oooo......',
    '....oobbbhoo....',
    '...obbbbbhhbo...',
    '...obbbbbbhbo...',
    '..obbbbbbbbbbo..',
    '..obbebbbebbbo..',
    '..obbebbbebbbo..',
    '..obbbbbbbbbbo..',
    '..obllbbbbbbbo..',
    '...obllbbbbbo...',
    '...obllllbbbo...',
    '....oooooooo....',
  ],
  /** Squashed, just landed. */
  land: [
    '....................',
    '......ooooooooo.....',
    '...oobbbbbbbbbhhoo..',
    '..obbbbbbbbbbbbhhbo.',
    '.obbbbebbbbbbebbbbbo',
    'obbbbbebbbbbbebbbbbo',
    'obllbbbbbbbbbbbbbbbo',
    '.obllllbbbbbbbbbbbo.',
    '..oooooooooooooooo..',
  ],
  /** Walk wobble: the top three rows lean one pixel left, then one pixel right. */
  walkA: idle.map((r, i) => (i <= 2 ? r.slice(1) + '.' : r)),
  walkB: idle.map((r, i) => (i <= 2 ? '.' + r.slice(0, -1) : r)),
} as const satisfies Record<string, SpriteMap>;

export type SlimeFrame = keyof typeof SLIME_FRAMES;

/** The castle (original pixel art: a keep with two crenellated towers, a flag and an arched gate), 32 x 24 px at x3 = CASTLE (96 x 72). */
export const CASTLE_SPRITE: SpriteMap = [
  '...............kaaaa............',
  '...............kaaa.............',
  '...............kaa..............',
  '...............k................',
  '...............k................',
  '..........kkk.kkkk.kkk..........',
  '.........kwwskwwwskwwsk.........',
  '.........kwwskwwwskwwsk.........',
  '.........kwwwwwwwwwwwsk.........',
  '.kk.kk.kkkwwwwwwwwwwwskkk.kk.kk.',
  'kwskwskwskwwwwwwwwwwwskwskwskwsk',
  'kwskwskwskwwwwwkkwwwwskwskwskwsk',
  'kwwwwwwwskwwwwwkkwwwwskwwwwwwwsk',
  'kwwwwwwwskwwwwwkkwwwwskwwwwwwwsk',
  'kwwwwwwwskwwwwwwwwwwwskwwwwwwwsk',
  'kwwwkwwwskwwwwwwwwwwwskwwwkwwwsk',
  'kwwwkwwwskwwwwwwwwwwwskwwwkwwwsk',
  'kwwwwwwwskwwwwwwwwwwwskwwwwwwwsk',
  'kwwwwwwwskwwwwwkkwwwwskwwwwwwwsk',
  'kwwwwwwwskwwwwkkkkwwwskwwwwwwwsk',
  'kwwwwwwwskwwwwkkkkwwwskwwwwwwwsk',
  'kwwwwwwwskwwwwkkkkwwwskwwwwwwwsk',
  'kwwwwwwwskwwwwkkkkwwwskwwwwwwwsk',
  'kwwwwwwwskwwwwkkkkwwwskwwwwwwwsk',
];

/** The collectible: a small gem, 8 x 8 px at x3 = COLLECTIBLE (24 x 24). Two frames for the stepped bob (a sparkle). */
export const GEM_FRAMES: readonly SpriteMap[] = [
  ['...kk...', '..kaak..', '.kaahak.', 'kaahaaak', 'kaaaaaak', '.kaaaak.', '..kaak..', '...kk...'],
  ['...kk...', '..kaak..', '.kaaaak.', 'kaaaaaak', 'kaaaahak', '.kaaaak.', '..kaak..', '...kk...'],
];

/** Firework bursts: spokes that fly outward and fade. Always the accent character; render.ts may swap the colour per burst. */
export const FIREWORK_FRAMES: readonly SpriteMap[] = [
  ['a.a.a', '.aaa.', 'aa.aa', '.aaa.', 'a.a.a'],
  ['a...a...a', '.........', '..a.a.a..', '.........', 'a.a...a.a', '.........', '..a.a.a..', '.........', 'a...a...a'],
  [
    'a.....a.....a',
    '.a....a....a.',
    '.............',
    '...a..a..a...',
    '.............',
    '.............',
    'aa.a.....a.aa',
    '.............',
    '.............',
    '...a..a..a...',
    '.............',
    '.a....a....a.',
    'a.....a.....a',
  ],
  [
    'a.....a.....a',
    '.a....a....a.',
    '.............',
    '.............',
    '.............',
    '.............',
    'aa.........aa',
    '.............',
    '.............',
    '.............',
    '.............',
    '.a....a....a.',
    'a.....a.....a',
  ],
];

export type SpriteRun = PixelRun;

/** A sprite as horizontal runs of one colour (fewer fillRects than one per pixel). render.ts memoises it per map. */
export const spriteRuns = pixelRuns;

export const spriteWidth = (map: SpriteMap): number => map[0]?.length ?? 0;
