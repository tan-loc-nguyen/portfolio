import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { UI, handoffCopy } from '../copy';
import { Button } from '../ui/button';
import { createCopier, createReturner, parseFrameMs, statusText, type CopyStatus, type Phase } from './contactCopy';

/** How far the bubble's left edge sits inside the button's right edge (tip 7px in, tail 3px from the bubble's edge). */
const BUBBLE_INSET = 10;

const TAIL = (
  <svg className="say-tail" viewBox="0 0 12 9" aria-hidden="true">
    <rect x="0" y="0" width="12" height="3" fill="var(--fg-strong)" />
    <rect x="0" y="3" width="8" height="3" fill="var(--fg-strong)" />
    <rect x="0" y="6" width="4" height="3" fill="var(--fg-strong)" />
    <rect x="2" y="0" width="8" height="3" fill="var(--accent)" />
    <rect x="2" y="3" width="4" height="3" fill="var(--accent)" />
  </svg>
);

/** The right edge the bubble must stay inside: the viewport, or the nearest clipping ancestor (the chat log). */
function clipRight(el: HTMLElement): number {
  let limit = document.documentElement.clientWidth;
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    if (getComputedStyle(p).overflowX !== 'visible') limit = Math.min(limit, p.getBoundingClientRect().left + p.clientLeft + p.clientWidth);
  }
  return limit;
}

/** One button: click copies and types the address in; after HOLD_MS it steps back. The Email link is the no-JS fallback. */
export function SayHello({ email, first }: { email: string; first: string }) {
  const c = handoffCopy(first);
  const label = UI.site.sayHello;
  const [phase, setPhase] = useState<Phase>('idle');
  const [status, setStatus] = useState<CopyStatus>('ready');
  const [pops, setPops] = useState(0);
  const [heldWidth, setHeldWidth] = useState<number>();
  const [wrap, setWrap] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const phaseRef = useRef<Phase>('idle');
  const copierRef = useRef<ReturnType<typeof createCopier>>(null);
  const returnerRef = useRef<ReturnType<typeof createReturner>>(null);

  const goTo = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
    if (next === 'idle') setHeldWidth(undefined);
  }, []);

  useEffect(() => {
    const frameMs = () => parseFrameMs(getComputedStyle(document.documentElement).getPropertyValue('--frame'));
    const returner = createReturner({ addressLength: email.length, labelLength: label.length, frameMs, onPhase: goTo });
    const copier = createCopier({
      text: email,
      getClipboard: () => navigator.clipboard,
      onStatus: (s) => {
        if (s === 'ready') {
          setStatus('ready');
          returner.start();
        } else {
          setStatus(s);
          if (s === 'copied') setPops((n) => n + 1);
        }
      },
    });
    copierRef.current = copier;
    returnerRef.current = returner;
    return () => {
      copier.dispose();
      returner.dispose();
    };
  }, [email, label, goTo]);

  // The label's font-size steps down (CSS) to fit the address on one line; below its floor the label wraps instead of clipping.
  useLayoutEffect(() => {
    const label = labelRef.current;
    const say = slotRef.current?.parentElement;
    if (phase === 'open' && label && say) {
      setWrap(label.scrollWidth > say.clientWidth - label.offsetLeft - parseFloat(getComputedStyle(buttonRef.current!).paddingRight) + 0.5);
    } else if (phase !== 'deleting') {
      setWrap(false);
    }
  }, [phase]);

  // The failure note says the address is selected.
  useEffect(() => {
    if (status !== 'failed' || !labelRef.current) return;
    const range = document.createRange();
    range.selectNodeContents(labelRef.current);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, [status]);

  // The body goes right of the tail; with no room on the right it flips to the left (same tip). The button is measured at its typed-out width.
  const placeBubble = (el: HTMLSpanElement | null) => {
    const button = buttonRef.current;
    const label = labelRef.current;
    const slot = slotRef.current;
    if (!el || !button || !label || !slot || el.dataset['placed']) return; // once per pop
    el.dataset['placed'] = '1';
    const full = label.offsetLeft + label.scrollWidth + parseFloat(getComputedStyle(button).paddingRight);
    const typed = Math.min(Math.max(button.offsetWidth, full), slot.parentElement?.clientWidth ?? Infinity);
    const right = button.getBoundingClientRect().left + typed;
    el.dataset['side'] = right + el.offsetWidth - BUBBLE_INSET <= clipRight(button) ? 'right' : 'left';
  };

  const onClick = () => {
    if (phaseRef.current === 'deleting') return;
    if (phaseRef.current === 'idle' || phaseRef.current === 'retyping') {
      returnerRef.current?.dispose(); // a click while it types back restarts from there
      setHeldWidth(buttonRef.current?.offsetWidth); // measured now: the fonts may have swapped in after mount
      goTo('open');
    }
    void copierRef.current?.copy();
  };

  const showsAddress = phase === 'open' || phase === 'deleting';
  const text = showsAddress ? email : label;
  const anim = phase === 'open' || phase === 'retyping' ? 'type' : phase === 'deleting' ? 'delete' : undefined;
  const bubble = phase === 'deleting' ? 'out' : phase === 'open' && status === 'copied' ? 'in' : undefined;

  return (
    <div className="say">
      <div ref={slotRef} className="say-slot">
        <Button
          ref={buttonRef}
          icon="mail"
          variant={showsAddress ? 'default' : 'primary'}
          className="say-btn"
          style={heldWidth ? { minWidth: heldWidth } : undefined}
          onClick={onClick}
        >
          <span ref={labelRef} className="say-label" data-anim={anim} data-wrap={wrap || undefined} style={{ '--n': text.length } as CSSProperties}>
            {text}
          </span>
        </Button>
        {bubble && (
          <span key={pops} ref={placeBubble} className="say-bubble px-corners" data-side="right" data-state={bubble} aria-hidden="true">
            {UI.site.copied}
            {TAIL}
          </span>
        )}
      </div>
      {status === 'failed' && <p className="say-note">{c.copyFailed}</p>}
      <p role="status" className="sr-only">
        {statusText(status, c.copied, c.copyFailed)}
      </p>
    </div>
  );
}
