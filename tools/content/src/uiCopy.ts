import { placeholderProblems } from '@portfolio/shared';
import { z } from 'zod';

// A string of the UI copy that may only use the listed {{placeholders}} (the code that shows it supplies exactly those).
const copy = (...allowed: string[]) =>
  z.string().min(1, 'must not be empty').superRefine((value, ctx) => {
    for (const problem of placeholderProblems(value, allowed)) ctx.addIssue({ code: 'custom', message: problem });
  });

const NAME = ['name'];

// Strict: a missing key would show nothing and a misspelt key would silently leave the real one unused.
export const UiCopySchema = z.strictObject({
  site: z.strictObject({
    contact: copy(...NAME),
    sayHello: copy(),
    copied: copy(),
    emptyProfile: copy(),
    footer: copy('year', 'fullName'),
  }),
  header: z.strictObject({ askLabel: copy(...NAME) }),
  ask: z.strictObject({
    headingChat: copy(...NAME),
    headingContact: copy(...NAME),
    noChat: copy(...NAME),
    prompt: copy(...NAME),
    cta: copy(),
    expectation: copy(...NAME),
    openLine: copy(),
    goToChat: copy(),
  }),
  chat: z.strictObject({
    asideLabel: copy(...NAME),
    closeLabel: copy(),
    empty: copy(...NAME),
    inputLabel: copy(),
    placeholder: copy(...NAME),
    placeholderEnded: copy(),
    conversationLabel: copy(),
    send: copy(),
    opening: copy(),
    loadFailed: copy(...NAME),
    tryAgain: copy(),
    retryButton: copy(),
    retryHint: copy(),
    youAsked: copy(),
    assistantSaid: copy(),
    cutOff: copy(),
    sourcesLabel: copy(),
    sourceLabel: copy('n', 'slug'),
    sourceQuote: copy('n', 'slug'),
  }),
  experience: z.strictObject({ seeDetails: copy(), closeLabel: copy() }),
  handoff: z.strictObject({
    lead: copy(...NAME),
    email: copy(),
    linkedin: copy(),
    copied: copy(),
    copyFailed: copy(),
    mailtoSubject: copy(),
  }),
  game: z.strictObject({
    title: copy(),
    goalCastle: copy(),
    goalKnow: copy(...NAME),
    goalGems: copy(),
    move: copy(),
    jump: copy(),
    drop: copy(),
    exit: copy(),
    start: copy(),
    resume: copy(),
    close: copy(),
    reopen: copy(),
    stopped: copy(),
    unavailable: copy(),
  }),
  notices: z.strictObject({
    nudge: copy(...NAME),
    sessionLimit: copy(...NAME),
    spendCap: copy(...NAME),
    rateLimited: copy(...NAME),
    tooLong: copy('maxChars'),
    empty: copy(),
    busy: copy(),
    unavailable: copy(...NAME),
    unavailableRetry: copy(...NAME),
    notReady: copy(...NAME),
  }),
});
export type UiCopy = z.infer<typeof UiCopySchema>;
