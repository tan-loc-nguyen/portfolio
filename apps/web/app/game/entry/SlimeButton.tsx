import { useSyncExternalStore } from 'react';
import { gameStore } from './gameStore';
import { prefetchGameProps } from './loadGame';
import { pixelRuns, SLIME_IDLE } from './slimeIdle';

const RUNS = pixelRuns(SLIME_IDLE);
const COLOUR: Record<string, string> = { o: 's-o', b: 's-b', l: 's-l', h: 's-h', e: 's-e' };

export const TOUCH_NOTE = 'This one needs a keyboard. Try it on desktop!';

/**
 * D6: the idle slime on the ask section's ground line, with the hint "psst, click me". Static markup (prerendered, no JS to see
 * it): the sprite is the same pixel map as the game's, drawn as inline SVG rects in the --slime-* tokens. Activating it starts the
 * lazy game, or, on a touch-only device, shows a note and loads nothing. Its position is where the game's slime starts (the
 * section's bottom edge, 16px from the right), so the game "wakes" the same slime up.
 */
export function SlimeButton() {
  const { note } = useSyncExternalStore(gameStore.subscribe, gameStore.getSnapshot, gameStore.getServerSnapshot);
  return (
    <div className="ask-ground">
      {note === 'ask' ? (
        <span role="status" className="slime-hint">
          {TOUCH_NOTE}
        </span>
      ) : (
        <span className="slime-hint" aria-hidden="true">
          psst, click me
        </span>
      )}
      <button
        type="button"
        className="slime-btn"
        aria-label="Start the slime game (keyboard required)"
        data-game-entry="ask"
        {...prefetchGameProps}
        onClick={(e) => gameStore.start(e.currentTarget, 'ask')}
      >
        <svg viewBox="0 0 16 11" width="48" height="33" aria-hidden="true" focusable="false" shapeRendering="crispEdges">
          {RUNS.map((r) => (
            <rect key={`${r.x},${r.y}`} x={r.x} y={r.y} width={r.w} height="1" className={COLOUR[r.c]} />
          ))}
        </svg>
      </button>
    </div>
  );
}
