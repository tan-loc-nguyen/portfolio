// Pixel-art icons drawn on a 9x9 grid and rendered as crisp rectangles in currentColor (no emoji, no image files).
const SUN = [
  '....X....',
  '.........',
  '...XXX...',
  '..XXXXX..',
  'X.XXXXX.X',
  '..XXXXX..',
  '...XXX...',
  '.........',
  '....X....',
];

const MOON = [
  '...XXX...',
  '..XXX....',
  '.XXXX....',
  '.XXXX....',
  '.XXXX....',
  '.XXXXX...',
  '..XXXXXX.',
  '...XXXXX.',
  '....XXX..',
];

const X = [
  'XX.....XX',
  '.XX...XX.',
  '..XX.XX..',
  '...XXX...',
  '....X....',
  '...XXX...',
  '..XX.XX..',
  '.XX...XX.',
  'XX.....XX',
];

const BITMAPS = { sun: SUN, moon: MOON, x: X } as const;

export function PixelIcon({ name, size = 18 }: { name: keyof typeof BITMAPS; size?: number }) {
  const rects: { x: number; y: number; w: number }[] = [];
  BITMAPS[name].forEach((row, y) => {
    for (const run of row.matchAll(/X+/g)) rects.push({ x: run.index, y, w: run[0].length });
  });
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 9 9"
      shapeRendering="crispEdges"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      {rects.map((r) => (
        <rect key={`${r.x}-${r.y}`} x={r.x} y={r.y} width={r.w} height={1} />
      ))}
    </svg>
  );
}
