// The idle slime pixel map (D31), shared by the idle button in the ask section (initial chunk: keep this file tiny) and by the
// game's sprites (sprites.ts). Palette characters: o outline, b body, l shade, h highlight, e eye (see sprites.ts PALETTE).
export const SLIME_IDLE: readonly string[] = [
  '.....oooooo.....',
  '...oobbbbbbhoo..',
  '..obbbbbbbhhhbo.',
  '.obbbbbbbbbhhbbo',
  '.obbbbbbbbbbbbbo',
  'obbbebbbbbebbbbo',
  'obbbebbbbbebbbbo',
  'obbbbbbbbbbbbbbo',
  'obllbbbbbbbbbbbo',
  '.obllllbbbbbbbo.',
  '..oooooooooooo..',
];

export type PixelRun = { x: number; y: number; w: number; c: string };

/** A pixel map as horizontal runs of one palette character ('.' is transparent): fewer shapes than one per pixel. */
export function pixelRuns(map: readonly string[]): PixelRun[] {
  const runs: PixelRun[] = [];
  map.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const c = row[x]!;
      let end = x + 1;
      while (end < row.length && row[end] === c) end++;
      if (c !== '.') runs.push({ x, y, w: end - x, c });
      x = end;
    }
  });
  return runs;
}
