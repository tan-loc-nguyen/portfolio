// The strings of the ask section and the chat panel (D6, D9, D17, D30). The text is content/assistant/ui-copy.yaml; the
// page uses whoever the profile says, so the owner's first name is a parameter.
import { LIMITS, fillTemplate } from '@portfolio/shared';
import { UI } from '../copy';

export { firstName } from '@portfolio/shared';

export function chatCopy(first: string) {
  const name = { name: first };
  return {
    /** The visible text of the prompt button (after the `>` glyph, before the blinking `_`). */
    promptText: fillTemplate(UI.ask.prompt, name),
    /** D8: the aside's accessible name. */
    asideLabel: fillTemplate(UI.chat.asideLabel, name),
    /** D6: the expectation line under the chips. */
    expectation: fillTemplate(UI.ask.expectation, name),
    /** D17 + D30 combined disclosure line, shown in the panel. */
    disclosure: fillTemplate(UI.chat.disclosure, { name: first, days: LIMITS.retentionDays }),
    /** D9: the dashed placeholder while the panel is open. */
    chatOpenLine: UI.ask.openLine,
    emptyChat: fillTemplate(UI.chat.empty, name),
    inputLabel: UI.chat.inputLabel,
    placeholder: fillTemplate(UI.chat.placeholder, name),
    placeholderEnded: UI.chat.placeholderEnded,
    closeLabel: UI.chat.closeLabel,
    conversationLabel: UI.chat.conversationLabel,
    send: UI.chat.send,
    opening: UI.chat.opening,
    loadFailed: fillTemplate(UI.chat.loadFailed, name),
    tryAgain: UI.chat.tryAgain,
    retryButton: UI.chat.retryButton,
    youAsked: UI.chat.youAsked,
    assistantSaid: UI.chat.assistantSaid,
    cutOff: UI.chat.cutOff,
    sourcesLabel: UI.chat.sourcesLabel,
  };
}
