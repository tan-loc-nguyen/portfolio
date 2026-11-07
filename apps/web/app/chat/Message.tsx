import { UI, sourceLabel, sourceQuoteLabel } from '../copy';
import { findAnchorElement } from './anchor';
import { useChatApi } from './ChatContext';
import type { Citation, UiMessage } from './chatReducer';
import { sourceChips } from './sourceChips';

const quoteKey = (messageId: string, c: Citation) => `${messageId}:${c.n}`;

/**
 * One line of the conversation. Everything the model or the corpus supplied is rendered as a React TEXT NODE: no
 * markup, no markdown, no auto-linking, no dangerouslySetInnerHTML (Review Focus 4). The model's [n] markers are not in
 * the text (citations arrive as their own events), so the sources are buttons built from `message.citations`,
 * one per page section (numbered 1..k in the order shown).
 */
export function Message({ message, streaming }: { message: UiMessage; streaming: boolean }) {
  const { goToCitation, openQuote, toggleQuote } = useChatApi();

  if (message.role === 'user') {
    return (
      <div className="chat-msg chat-user">
        <span className="chat-user-glyph" aria-hidden="true">
          &gt;
        </span>
        <p className="m-0">
          <span className="sr-only">{UI.chat.youAsked}</span>
          {message.text}
        </p>
      </div>
    );
  }

  const waiting = streaming && !message.complete;
  const chips = sourceChips(message.citations, (anchor) => findAnchorElement(anchor) !== null);
  const quoted = chips.find(({ citation }) => quoteKey(message.id, citation) === openQuote);
  return (
    <div className="chat-msg">
      <p className="chat-answer m-0">
        <span className="sr-only">{UI.chat.assistantSaid}</span>
        {message.text}
        {waiting ? <span className="chat-cursor" aria-hidden="true" data-testid="chat-cursor" /> : null}
      </p>
      {!waiting && !message.complete && message.text ? <p className="chat-cut">{UI.chat.cutOff}</p> : null}
      {chips.length > 0 ? (
        <ul className="chat-sources" aria-label={UI.chat.sourcesLabel}>
          {chips.map(({ citation: c, number }) => {
            const key = quoteKey(message.id, c);
            // A source with no place on the page (no anchor, an invalid one, or none that exists here) shows its text
            // instead: always a disclosure button (aria-expanded), never only after the first click.
            const disclosure = findAnchorElement(c.anchor) === null;
            return (
              <li key={c.n}>
                <button
                  type="button"
                  className="px-corners chat-cite"
                  aria-label={sourceLabel(number, c.slug)}
                  data-cite-key={key}
                  aria-expanded={disclosure ? openQuote === key : undefined}
                  aria-controls={disclosure ? `quote-${key}` : undefined}
                  onClick={() => {
                    if (!goToCitation(c)) toggleQuote(key);
                  }}
                >
                  [{number}]
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {quoted ? (
        <blockquote id={`quote-${quoteKey(message.id, quoted.citation)}`} className="chat-quote" data-testid="citation-quote">
          <span className="sr-only">{sourceQuoteLabel(quoted.number, quoted.citation.slug)}</span>
          {quoted.citation.citedText}
        </blockquote>
      ) : null}
    </div>
  );
}
