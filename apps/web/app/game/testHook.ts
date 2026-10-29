// e2e-only (Task 9.4): `window.__game`, installed by Game.tsx behind `__GAME_TEST_HOOK__`, which vite.config.ts sets to true ONLY for the
// showcase build (UI_SHOWCASE=1, a separate build directory). In the production build the guard is a compile-time `false`, this
// module is never imported, and build-output.spec.ts proves the string `__game` is in no shipped chunk.
import { SLIME } from './physics';
import type { GameController } from './controller';

export type GameTestHook = {
  /** The live game state (body, world, run, setId, summary). */
  state: GameController['state'];
  /** Put the slime on the castle ground in front of the castle: the next frame ends the run. */
  finishNow(): void;
  /** Put the slime at (x, y) in page coordinates, at rest in the air. */
  teleport(x: number, y: number): void;
  /** Measure the page again right now (after the test changed the DOM): rebuilds `state.world`. */
  remeasure(): void;
};

declare global {
  interface Window {
    __game?: GameTestHook;
  }
}

export function installTestHook(game: GameController): () => void {
  const hook: GameTestHook = {
    state: game.state,
    finishNow() {
      const { castle, bounds } = game.state.world;
      game.state.body = { ...game.state.body, x: castle.x + 8, y: bounds.floorY - SLIME.h, vx: 0, vy: 0, onGround: true };
    },
    teleport(x, y) {
      game.state.body = { ...game.state.body, x, y, vx: 0, vy: 0, onGround: false };
    },
    remeasure: () => game.remeasure(),
  };
  window.__game = hook;
  return () => {
    if (window.__game === hook) delete window.__game;
  };
}
