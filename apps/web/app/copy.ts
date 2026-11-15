// The site's text lives in content/assistant/ui-copy.yaml (built into ./generated/ui-copy.json by `pnpm content:build`).
// This module fills its {{placeholders}}; the keys are checked when the content is built, so a missing one never reaches here.
import { LIMITS, fillTemplate } from '@portfolio/shared';
import copy from './generated/ui-copy.json';

export const UI = copy;

/** `first` is the owner's first name. */
export const askCopy = (first: string) => ({
  headingChat: fillTemplate(UI.ask.headingChat, { name: first }),
  headingContact: fillTemplate(UI.ask.headingContact, { name: first }),
  noChat: fillTemplate(UI.ask.noChat, { name: first }),
  cta: UI.ask.cta,
  goToChat: UI.ask.goToChat,
});

export const handoffCopy = (first: string) => ({
  lead: fillTemplate(UI.handoff.lead, { name: first }),
  email: UI.handoff.email,
  linkedin: UI.handoff.linkedin,
  copied: UI.handoff.copied,
  copyFailed: UI.handoff.copyFailed,
});

/** The how-to-play box: `first` is the owner's first name. */
export const gameCopy = (first: string) => ({ ...UI.game, goalKnow: fillTemplate(UI.game.goalKnow, { name: first }) });

export const contactLine = (first: string): string => fillTemplate(UI.site.contact, { name: first });
export const footerLine = (fullName: string, year: number): string => fillTemplate(UI.site.footer, { year, fullName });
export const headerAskLabel = (first: string): string => fillTemplate(UI.header.askLabel, { name: first });

export const sourceLabel = (n: number, slug: string): string => fillTemplate(UI.chat.sourceLabel, { n, slug });
export const sourceQuoteLabel = (n: number, slug: string): string => fillTemplate(UI.chat.sourceQuote, { n, slug });

/** The notice texts: `{{maxChars}}` is the server's message limit. */
export const noticeTexts = (first: string) => ({
  nudge: fillTemplate(UI.notices.nudge, { name: first }),
  session_limit: fillTemplate(UI.notices.sessionLimit, { name: first }),
  spend_cap: fillTemplate(UI.notices.spendCap, { name: first }),
  rate_limited: fillTemplate(UI.notices.rateLimited, { name: first }),
  too_long: fillTemplate(UI.notices.tooLong, { maxChars: LIMITS.maxMessageChars }),
  empty: UI.notices.empty,
  busy: UI.notices.busy,
  unavailable: fillTemplate(UI.notices.unavailable, { name: first }),
  unavailable_retry: fillTemplate(UI.notices.unavailableRetry, { name: first }),
  not_ready: fillTemplate(UI.notices.notReady, { name: first }),
});
