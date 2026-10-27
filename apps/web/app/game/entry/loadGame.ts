// The game is its own chunk (Game.tsx and everything below it: physics, sprites, the fun facts). The page starts the download on
// the first sign of intent (pointer over, keyboard focus on the slime button or the footer link); React.lazy joins the same promise
// when the game starts. Touch-only devices never download it.
import { isTouchOnly } from './gameStore';

let loading: Promise<typeof import('../Game')> | null = null;

/** Starts (or joins) the download. A failed download is forgotten so the next start tries again. */
export function loadGame(): Promise<typeof import('../Game')> {
  loading ??= import('../Game').catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

export function prefetchGame(): void {
  if (isTouchOnly()) return;
  loadGame().catch(() => undefined);
}

export const prefetchGameProps = { onPointerEnter: prefetchGame, onFocus: prefetchGame } as const;
