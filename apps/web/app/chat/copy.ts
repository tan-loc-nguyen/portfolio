// The strings of the ask section and the chat panel (D6, D9, D17, D30). The spec writes them for the real owner
// ("Tan"); the page uses whoever the profile says, so the owner's first name is a parameter.
import { LIMITS } from '@portfolio/shared';

/** The first word of the profile name ("Tan Nguyen" -> "Tan"). */
export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || 'the owner';
}

export function chatCopy(first: string) {
  return {
    /** The visible text of the prompt button (after the `>` glyph, before the blinking `_`). */
    promptText: `ask anything about ${first}'s work`,
    /** D8: the aside's accessible name. */
    asideLabel: `Chat with ${first}'s assistant`,
    /** D6: the expectation line under the chips. */
    expectation: `Answers come only from ${first}'s resume and project notes, with sources.`,
    /** D17 + D30 combined disclosure line, shown in the panel. */
    disclosure: `Chats are kept for ${LIMITS.retentionDays} days and unanswered questions are saved anonymously so ${first} can improve this assistant.`,
    /** D9: the dashed placeholder while the panel is open. */
    chatOpenLine: 'chat is open in the panel',
    emptyChat: `Ask anything about ${first}'s experience, skills or projects.`,
    inputLabel: 'Your question',
    placeholder: `ask anything about ${first}'s work`,
  };
}
