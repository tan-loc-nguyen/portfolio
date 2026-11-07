import { useSyncExternalStore, type CSSProperties } from 'react';
import { chatCopy, firstName } from '../chat/copy';
import { askCopy } from '../copy';
import { HandoffCard } from '../chat/HandoffCard';
import { SlimeButton } from '../game/entry/SlimeButton';
import { openStore } from '../chat/openStore';
import { prefetchProps } from '../chat/prefetch';
import type { ProfileFm } from '../content/types';
import { Chip } from '../ui/chip';

const PROMPT_GLYPH = '> ';

/**
 * D6/D9: the ask section right after the hero. STATIC (prerendered, initial chunk) and tiny: it only talks to the
 * open store, so no chat code, zod or dialog library is in the initial JS. The prompt is a <button> that opens the panel
 * on activation (never on focus, WCAG 3.2.1); a chip opens it and asks its question; while the panel is open the prompt has moved
 * there and the section is a dashed empty socket (stepped hand-off, chat.css).
 *
 * `chatEnabled=false` (no endpoint at build time): no chat entry point at all, just the contact card (decision log).
 */
export function AskSection({ profile, chatEnabled }: { profile: ProfileFm; chatEnabled: boolean }) {
  const first = firstName(profile.name);
  const c = chatCopy(first);
  const ask = askCopy(first);
  const { open } = useSyncExternalStore(openStore.subscribe, openStore.getSnapshot, openStore.getServerSnapshot);

  if (!chatEnabled) {
    return (
      <section id="ask" aria-labelledby="ask-title" className="ask px-panel mb-16 sm:mb-24">
        <h2 id="ask-title" className="sr-only">
          {ask.headingContact}
        </h2>
        <p className="m-0 mb-3 text-fg-strong">{ask.noChat}</p>
        <HandoffCard first={first} email={profile.email} linkedin={profile.links.linkedin} question={null} />
        <SlimeButton />
      </section>
    );
  }

  return (
    <section id="ask" aria-labelledby="ask-title" data-open={open} className="ask px-panel mb-16 sm:mb-24">
      <h2 id="ask-title" className="sr-only">
        {ask.headingChat}
      </h2>
      <div className="ask-stage">
        <div className="ask-row">
          <button
            type="button"
            data-chat-opener="ask"
            className="px-corners ask-prompt"
            {...prefetchProps}
            onClick={(e) => openStore.open(e.currentTarget)}
          >
            <span className="ask-glyph" aria-hidden="true">
              &gt;
            </span>
            <span className="ask-text">
              {c.promptText}
              <span className="cursor" aria-hidden="true" />
            </span>
            <span className="ask-cta" aria-hidden="true">
              {ask.cta}
            </span>
          </button>
          <div className="ask-open">
            <p className="ask-open-line" style={{ '--chars': PROMPT_GLYPH.length + c.chatOpenLine.length } as CSSProperties}>
              <span aria-hidden="true">{PROMPT_GLYPH}</span>
              {c.chatOpenLine}
            </p>
            <button
              type="button"
              data-chat-opener="go"
              className="ask-go"
              // no opener argument: Esc still returns focus to what opened the chat in the first place
              onClick={() => openStore.open()}
            >
              {ask.goToChat}
              <span className="ask-go-arrow" aria-hidden="true">
                →
              </span>
            </button>
          </div>
        </div>
        <div className="ask-fold">
          <div className="ask-fold-in">
            <div className="ask-fold-body">
              <ul className="ask-chips">
                {profile.example_questions.map((q) => (
                  <li key={q}>
                    <Chip {...prefetchProps} onClick={(e) => openStore.request(q, e.currentTarget)}>
                      {q}
                    </Chip>
                  </li>
                ))}
              </ul>
              <p className="ask-note">{c.expectation}</p>
            </div>
          </div>
        </div>
      </div>
      <SlimeButton />
    </section>
  );
}
