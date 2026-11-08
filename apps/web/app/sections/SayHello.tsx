import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { UI, handoffCopy } from '../copy';
import { createCopier, statusText, type CopyStatus } from './contactCopy';

const GLYPH = '> ';

/**
 * Contact: an idle "> Say hello?" prompt. The first activation types the address out and copies it (in the click, so
 * the browser allows it). The address is not in the idle HTML at all; the Email link next to this is the no-JS fallback.
 */
export function SayHello({ email, first }: { email: string; first: string }) {
  const c = handoffCopy(first);
  const [revealed, setRevealed] = useState(false);
  const [status, setStatus] = useState<CopyStatus>('ready');
  const copyRef = useRef<HTMLButtonElement>(null);
  const addressRef = useRef<HTMLSpanElement>(null);
  const copierRef = useRef<ReturnType<typeof createCopier>>(null);

  useEffect(() => {
    const copier = createCopier({ text: email, getClipboard: () => navigator.clipboard, onStatus: setStatus });
    copierRef.current = copier;
    return () => copier.dispose();
  }, [email]);

  useEffect(() => {
    if (revealed) copyRef.current?.focus();
  }, [revealed]);

  // The failure note says the address is selected.
  useEffect(() => {
    if (status !== 'failed' || !addressRef.current) return;
    const range = document.createRange();
    range.selectNodeContents(addressRef.current);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, [status]);

  const copy = () => void copierRef.current?.copy();

  return (
    <div className="say">
      {revealed ? (
        <div className="say-row">
          <p className="say-line" style={{ '--chars': GLYPH.length + email.length } as CSSProperties}>
            <span className="say-glyph" aria-hidden="true">
              {GLYPH}
            </span>
            <span ref={addressRef}>{email}</span>
          </p>
          <button ref={copyRef} type="button" className="say-copy" data-state={status === 'copied' ? 'copied' : 'ready'} onClick={copy}>
            {status === 'copied' ? c.copied : c.copy}
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="say-hello"
          onClick={() => {
            setRevealed(true);
            copy();
          }}
        >
          <span className="say-glyph" aria-hidden="true">
            &gt;
          </span>
          {UI.site.sayHello}
          <span className="cursor" aria-hidden="true" />
        </button>
      )}
      {status === 'failed' && <p className="say-note">{c.copyFailed}</p>}
      <p role="status" className="sr-only">
        {statusText(status, c.copied, c.copyFailed)}
      </p>
    </div>
  );
}
