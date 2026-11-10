import { handoffCopy } from '../copy';
import { SayHello } from '../sections/SayHello';
import { TextLink } from '../sections/ExternalLink';
import { buildMailto } from './mailto';

/**
 * D16 option A: the lead, the "Say hello?" button (copies the address) and LinkedIn / Email links (the mailto carries the
 * subject and the visitor's last question). Static (initial chunk): the page uses it alone when the chat is not configured.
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
  const c = handoffCopy(first);
  return (
    <div className="chat-card" data-testid="handoff-card">
      <p className="chat-card-lead">{lead ?? c.lead}</p>
      <SayHello email={email} first={first} />
      <div className="chat-card-actions">
        <TextLink href={linkedin} external icon="linkedin-2">
          {c.linkedin}
        </TextLink>
        <TextLink href={buildMailto(email, question)} icon="mail">
          {c.email}
        </TextLink>
      </div>
    </div>
  );
}
