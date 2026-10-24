import { useRef, useState } from 'react';
import { TextLink } from '../sections/ExternalLink';
import { Button } from '../ui/button';
import { buildMailto } from './mailto';

type CopyStatus = 'idle' | 'copied' | 'failed';

/** Clipboard API first; without it (insecure context, denied) select the visible address so the visitor can copy it. */
async function copyText(text: string, fallbackEl: HTMLElement | null): Promise<'copied' | 'failed'> {
  try {
    await navigator.clipboard.writeText(text);
    return 'copied';
  } catch {
    /* fall through to the selection fallback */
  }
  if (!fallbackEl) return 'failed';
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(fallbackEl);
  selection?.removeAllRanges();
  selection?.addRange(range);
  try {
    if (document.execCommand('copy')) return 'copied';
  } catch {
    /* the address stays selected */
  }
  return 'failed';
}

/**
 * D16 option A: "Email <first>" (a mailto with the subject and the visitor's last question), "Copy email" for visitors
 * without a mail app, and LinkedIn. Static (initial chunk): the page uses it alone when the chat is not configured.
 * The question is plain text for the mailto body only (encoded in mailto.ts); it is never rendered as markup.
 */
export function HandoffCard({
  first,
  email,
  linkedin,
  question,
  lead,
}: {
  first: string;
  email: string;
  linkedin: string;
  question: string | null;
  lead?: string;
}) {
  const [status, setStatus] = useState<CopyStatus>('idle');
  const addressRef = useRef<HTMLElement>(null);

  async function copy() {
    setStatus(await copyText(email, addressRef.current));
  }

  return (
    <div className="chat-card" data-testid="handoff-card">
      <p className="chat-card-lead">{lead ?? `Reach ${first} directly`}</p>
      <div className="chat-card-actions">
        <Button href={buildMailto(email, question)} variant="primary">
          Email {first}
        </Button>
        <Button onClick={copy}>Copy email</Button>
        <TextLink href={linkedin} external>
          LinkedIn
        </TextLink>
      </div>
      <p className="chat-card-email">
        <code ref={addressRef}>{email}</code>
      </p>
      <p role="status" className="chat-card-status">
        {status === 'copied' ? 'Email address copied.' : null}
        {status === 'failed' ? 'Could not copy automatically. The address is selected: press Ctrl+C (Cmd+C on a Mac).' : null}
      </p>
    </div>
  );
}
