import { Component, lazy, Suspense, useCallback, useState, useSyncExternalStore, type ReactNode } from 'react';
import { gameStore } from './gameStore';
import { loadGame } from './loadGame';

/** The game chunk could not be downloaded (or crashed): the page carries on without it. Never an error page for an easter egg. */
class GameBoundary extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.props.onFail();
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * Static (initial chunk, tiny). Owns the polite live region (it exists from the first paint, so the first announcement is
 * spoken) and mounts the lazy game while it is running. Nothing here imports game code: Game.tsx is a dynamic import.
 */
export function GameHost({ first }: { first: string }) {
  const { running, announcement } = useSyncExternalStore(gameStore.subscribe, gameStore.getSnapshot, gameStore.getServerSnapshot);
  const [Game, setGame] = useState(() => lazy(loadGame));
  const [attempt, setAttempt] = useState(0);
  const onFail = useCallback(() => {
    gameStore.stop();
    gameStore.announce('The game could not be loaded.');
    setGame(() => lazy(loadGame)); // a settled lazy component never loads again: the next start gets a new one
    setAttempt((n) => n + 1);
  }, []);
  return (
    <>
      {/* role=status is polite by itself: no explicit aria-live (chat.spec selects the chat's own [aria-live] region) */}
      <div role="status" className="sr-only" data-game-live>
        {announcement}
      </div>
      {running ? (
        <GameBoundary key={attempt} onFail={onFail}>
          <Suspense fallback={null}>
            <Game first={first} />
          </Suspense>
        </GameBoundary>
      ) : null}
    </>
  );
}
