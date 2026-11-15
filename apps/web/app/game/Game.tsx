import { useEffect, useRef, useState } from 'react';
import { gameCopy, UI } from '../copy';
import { PixelIcon } from '../theme/PixelIcon';
import { Button } from '../ui/button';
import { createGame, type Summary } from './controller';
import { createDomHost } from './domHost';
import { gameStore } from './entry/gameStore';
import FACTS from '../generated/fun-facts.json';
import './game.css';

const START_NOTICE = 'Game mode on, press Escape to exit';
const TOAST_MS = 4000;

const seconds = (ms: number): string => (Math.round(ms) / 1000).toFixed(1);

/**
 * The slime game (D24, D31), lazy: this module and everything below it is its own chunk. The component renders the canvas, the
 * how-to-play box (up until a key or its x; the run clock starts when it first closes; a "?" brings it back), the toast and the
 * end card; the loop is controller.ts (framework-free, unit tested), the real DOM behind it is domHost.ts.
 *
 * Contract with the page: `html[data-game=on]` exists only while this is mounted; the canvas is fixed, `pointer-events: none` and
 * `aria-hidden`; the game never takes focus (it releases the opener's, which gets it back on exit); everything it adds or sets
 * (listeners, data attributes, the contact flash) is removed by `teardown`, which the unmount runs too.
 */
export default function Game({ first }: { first: string }) {
  const c = gameCopy(first);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const toastRef = useRef<HTMLDivElement>(null);
  const playAgainRef = useRef<HTMLButtonElement>(null);
  const restartRef = useRef<() => void>(() => undefined);
  const exitRef = useRef<() => void>(() => undefined);
  const [toast, setToast] = useState<string | null>(null);
  const [end, setEnd] = useState<Summary | null>(null);
  const [help, setHelp] = useState(true);
  const [helpTop, setHelpTop] = useState<number | null>(null);
  const beginClockRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const root = document.documentElement;
    let toastTimer = 0;
    let torn = false;
    let removeHook: (() => void) | undefined;

    const flash = (on: boolean) => {
      const contact = document.getElementById('contact');
      if (on) contact?.setAttribute('data-game-flash', '');
      else contact?.removeAttribute('data-game-flash');
    };

    const teardown = () => {
      if (torn) return;
      torn = true;
      clearTimeout(toastTimer);
      removeHook?.();
      game?.stop();
      delete root.dataset['game'];
      flash(false);
    };

    /** Esc / "exit game": undo everything, give focus back to what started the game, unmount. */
    const exit = () => {
      teardown();
      const opener = gameStore.getOpener();
      gameStore.stop();
      gameStore.announce('Game mode off');
      if (opener?.isConnected) opener.focus();
    };

    let game: ReturnType<typeof createGame> | undefined;
    try {
      game = createGame(createDomHost(canvas), FACTS, {
        onCollect(fact) {
          setToast(fact);
          gameStore.announce(fact);
          clearTimeout(toastTimer);
          toastTimer = window.setTimeout(() => setToast(null), TOAST_MS);
        },
        onRun(run, summary) {
          if (run.phase === 'playing') {
            setEnd(null);
            setToast(null);
            flash(false);
          }
          if (summary) {
            setEnd(summary);
            flash(true);
            gameStore.announce(
              `Cleared. ${summary.total > 0 ? `You found ${summary.found} of ${summary.total} facts in` : 'Your time was'} ${seconds(summary.ms)} seconds. Best time ${seconds(summary.best)} seconds.`,
            );
          }
        },
        onSlime(x, y) {
          const el = toastRef.current;
          if (!el) return;
          const cx = Math.min(Math.max(x, 130), window.innerWidth - 130);
          el.style.transform = `translate(${Math.round(cx)}px, ${Math.round(Math.max(y - 12, 70))}px) translate(-50%, -100%)`;
        },
        onExit: exit,
        onError() {
          // the controller has stopped itself: put the page back and say so (the live region is not part of the game)
          teardown();
          gameStore.stop();
          gameStore.announce(UI.game.stopped);
          const opener = gameStore.getOpener();
          if (opener?.isConnected) opener.focus();
        },
      }, { deferClock: true });
      restartRef.current = () => game?.restart();
      beginClockRef.current = () => game?.beginClock();
      exitRef.current = exit;
      if (!game.start()) throw new Error('the page has no ask section or footer to play on');
    } catch {
      // never let the easter egg break the page: undo, say so, carry on
      teardown();
      gameStore.stop();
      gameStore.announce(UI.game.unavailable);
      return;
    }
    // The game never takes focus. The button that started it hands its focus back (so Space jumps instead of pressing it again).
    const opener = gameStore.getOpener();
    if (opener && document.activeElement === opener) opener.blur();
    root.dataset['game'] = 'on';
    gameStore.announce(START_NOTICE);
    if (__GAME_TEST_HOOK__) void import('./testHook').then((m) => (torn ? undefined : (removeHook = m.installTestHook(game!))));
    return teardown;
  }, []);

  useEffect(() => {
    if (end) playAgainRef.current?.focus();
  }, [end]);

  // Any key but Esc closes the box (a held key repeating does not) and the first close starts the run clock. The key still reaches the game; Esc only exits it.
  useEffect(() => {
    if (!help) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.key === 'Escape') return;
      setHelp(false);
      beginClockRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [help]);

  // The "?" sits under the real header (one row from 768px, two rows below), which can change size (fonts, resize).
  useEffect(() => {
    const header = document.querySelector('header');
    if (!header || typeof ResizeObserver === 'undefined') return;
    const measure = () => setHelpTop(Math.round(header.getBoundingClientRect().bottom) + 12);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  const closeHelp = () => {
    setHelp(false);
    beginClockRef.current();
  };

  return (
    <>
      <canvas ref={canvasRef} className="game-canvas" aria-hidden="true" data-game-ui />
      {help && !end ? (
        <section className="game-howto px-panel" aria-labelledby="game-howto-title" data-game-ui>
          <div className="game-howto-head">
            <h2 id="game-howto-title">{c.title}</h2>
            <Button size="icon" aria-label={c.close} onClick={closeHelp}>
              <PixelIcon name="x" />
            </Button>
          </div>
          <ul className="game-goal">
            <li>{c.goalCastle}</li>
            <li>{c.goalKnow}</li>
            <li>{c.goalGems}</li>
          </ul>
          <dl className="game-keys">
            <dt>
              <kbd className="px-corners game-key">←</kbd>
              <kbd className="px-corners game-key">→</kbd>
            </dt>
            <dd>{c.move}</dd>
            <dt>
              <kbd className="px-corners game-key">space</kbd>
            </dt>
            <dd>{c.jump}</dd>
            <dt>
              <kbd className="px-corners game-key">↓</kbd>
            </dt>
            <dd>{c.drop}</dd>
            <dt>
              <kbd className="px-corners game-key">esc</kbd>
            </dt>
            <dd>{c.exit}</dd>
          </dl>
          <p className="game-start">{c.start}</p>
        </section>
      ) : null}
      {!help && !end ? (
        <Button size="icon" className="game-help" aria-label={c.reopen} title={c.reopen} style={helpTop === null ? undefined : { top: helpTop }} onClick={() => setHelp(true)} data-game-ui>
          <span aria-hidden="true">?</span>
        </Button>
      ) : null}
      {toast ? (
        <div ref={toastRef} className="game-toast" aria-hidden="true" data-game-ui>
          {toast}
        </div>
      ) : null}
      {end ? (
        <section className="game-card" aria-labelledby="game-end-title" data-game-ui>
          <h2 id="game-end-title">you made it</h2>
          <dl>
            {end.total > 0 ? (
              <>
                <dt>facts found</dt>
                <dd>
                  {end.found}/{end.total}
                </dd>
              </>
            ) : null}
            <dt>time</dt>
            <dd>{seconds(end.ms)} s</dd>
            <dt>best</dt>
            <dd>
              {seconds(end.best)} s{end.isBest ? ' (new best)' : ''}
            </dd>
          </dl>
          {end.facts.length > 0 ? (
            <ul className="game-facts">
              {end.facts.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          ) : null}
          <div className="game-actions">
            <Button ref={playAgainRef} variant="primary" onClick={() => restartRef.current()}>
              play again
            </Button>
            <Button onClick={() => exitRef.current()}>exit game</Button>
          </div>
        </section>
      ) : null}
    </>
  );
}
