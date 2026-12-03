import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';

type Options = {
  /** True while the modal is open and should own a history entry (full screen on a phone). */
  push: boolean;
  /** The hash the visitor sees; never an element id on the page (that would scroll). */
  hash: string;
  /** The key in history state that marks the entry as this modal's. */
  marker: string;
  /** Closes the modal; must be stable. */
  close: () => void;
};

/**
 * The Back gesture closes a full-screen modal: opening pushes one marked history entry, and the modal closes when that
 * entry goes away. If the current entry already carries the marker (Back, then Forward), nothing is pushed but it still
 * counts as ours. Returns the close to call from the modal: it pops our entry when there is one.
 */
export function useBackToClose({ push, hash, marker, close }: Options): () => void {
  const navigate = useNavigate();
  const { state } = useLocation();
  const marked = typeof state === 'object' && state !== null && (state as Record<string, unknown>)[marker] === true;
  const pushed = useRef(false); // our entry is on the stack
  const prevMarked = useRef(marked);

  useEffect(() => {
    if (push && !pushed.current) {
      pushed.current = true;
      if (!marked) void navigate(hash, { preventScrollReset: true, state: { [marker]: true } });
    }
  }, [push, navigate, marked, hash, marker]);

  useEffect(() => {
    // The entry went away (Back, or our own navigate(-1)): the modal closes with it.
    if (prevMarked.current && !marked && pushed.current) {
      pushed.current = false;
      close();
    }
    prevMarked.current = marked;
  }, [marked, close]);

  return useCallback(() => {
    if (pushed.current) {
      void navigate(-1);
      // safety net: if no popstate arrives, do not leave the modal stuck open
      window.setTimeout(() => {
        if (pushed.current) {
          pushed.current = false;
          close();
        }
      }, 500);
    } else {
      close();
    }
  }, [navigate, close]);
}
