import { useSyncExternalStore } from 'react';
import { gameStore } from './gameStore';
import { prefetchGameProps } from './loadGame';
import { TOUCH_NOTE } from './SlimeButton';

/** The footer's "play the game": a button (it starts something, it does not navigate) that looks like the page's text links. */
export function PlayGameLink() {
  const { note } = useSyncExternalStore(gameStore.subscribe, gameStore.getSnapshot, gameStore.getServerSnapshot);
  return (
    <p className="m-0 mt-2">
      <button
        type="button"
        data-game-entry="footer"
        className="inline-flex min-h-10 cursor-pointer items-center bg-transparent p-0 font-body text-sm font-bold text-fg-strong underline decoration-2 underline-offset-4 hover:bg-fg-strong hover:text-bg"
        {...prefetchGameProps}
        onClick={(e) => gameStore.start(e.currentTarget, 'footer')}
      >
        play the game<span className="sr-only"> (keyboard required)</span>
      </button>
      {note === 'footer' ? (
        <span role="status" className="ml-3 text-sm">
          {TOUCH_NOTE}
        </span>
      ) : null}
    </p>
  );
}
