import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { UI, handoffCopy } from '../copy';
import { Button } from '../ui/button';
import { createCopier, createReturner, parseFrameMs, statusText, type CopyStatus, type Phase } from './contactCopy';

const TAIL = (
  <svg className="say-tail" viewBox="0 0 12 9" aria-hidden="true">
    <rect x="0" y="0" width="12" height="3" fill="var(--fg-strong)" />
    <rect x="0" y="3" width="8" height="3" fill="var(--fg-strong)" />
    <rect x="0" y="6" width="4" height="3" fill="var(--fg-strong)" />
    <rect x="2" y="0" width="8" height="3" fill="var(--accent)" />
    <rect x="2" y="3" width="4" height="3" fill="var(--accent)" />
  </svg>
);

/**
 * One button: "Say hello?" -> click copies the address, the same button types it into its label and a "copied" bubble
 * pops; after HOLD_MS everything steps back. The Email link next to it is the no-JS fallback.
 */
export function SayHello({ email, first }: { email: string; first: string }) {
  const c = handoffCopy(first);
  const label = UI.site.sayHello;
  const [phase, setPhase] = useState<Phase>('idle');
  const [status, setStatus] = useState<CopyStatus>('ready');
  const [pops, setPops] = useState(0);
  const [heldWidth, setHeldWidth] = useState<number>();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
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

  // The failure note says the address is selected.
  useEffect(() => {
    if (status !== 'failed' || !labelRef.current) return;
    const range = document.createRange();
    range.selectNodeContents(labelRef.current);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, [status]);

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
      <div className="say-slot">
        <Button
          ref={buttonRef}
          icon="mail"
          variant={showsAddress ? 'default' : 'primary'}
          className="say-btn"
          style={heldWidth ? { minWidth: heldWidth } : undefined}
          onClick={onClick}
        >
          <span ref={labelRef} className="say-label" data-anim={anim} style={{ '--n': text.length } as CSSProperties}>
            {text}
          </span>
        </Button>
        {bubble && (
          <span key={pops} className="say-bubble px-corners" data-state={bubble} aria-hidden="true">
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
