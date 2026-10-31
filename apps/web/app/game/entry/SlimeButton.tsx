import { useSyncExternalStore } from 'react';
import { gameStore, TOUCH_NOTE } from './gameStore';
import { prefetchGameProps } from './loadGame';
import { GroundLine } from '../../ui/ground-line';
import { pixelRuns, SLIME_IDLE } from './slimeIdle';

const RUNS = pixelRuns(SLIME_IDLE);
const COLOUR: Record<string, string> = { o: 's-o', b: 's-b', l: 's-l', h: 's-h', e: 's-e' };

/**
 * D6: the idle slime on the ask section's ground line, with the hint "psst, click me". Static markup (prerendered, no JS to see
 * it): the sprite is the same pixel map as the game's, drawn as inline SVG rects in the --slime-* tokens. Activating it starts the
 * lazy game, or, on a touch-only device, shows a note and loads nothing. The button IS the slime, so it is `data-no-platform`
 * (D33): the game's slime starts exactly where the sprite is, standing on the ground line under it. The hint is `data-no-platform`
 * too: it is hidden while the game runs, and a platform must not vanish on a re-measure.
 */
export function SlimeButton() {
  const { note } = useSyncExternalStore(gameStore.subscribe, gameStore.getSnapshot, gameStore.getServerSnapshot);
  return (
    <div className="ask-ground">
      <GroundLine />
      {note === 'ask' ? (
        <span className="slime-hint">
          {TOUCH_NOTE}
        </span>
      ) : (
        <span className="slime-hint" aria-hidden="true" data-no-platform>
          psst, click me
        </span>
      )}
      <button
        type="button"
        className="slime-btn"
        aria-label="Start the slime game (keyboard required)"
        data-game-entry="ask"
        data-no-platform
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
