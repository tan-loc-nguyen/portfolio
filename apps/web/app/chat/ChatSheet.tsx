import { restoreFocus } from './focus';
import { Sheet, SheetContent } from '../ui/sheet';
import { ChatBody } from './ChatBody';
import { useChatApi } from './ChatContext';
import { chatCopy } from './copy';
import { openStore } from './openStore';

/**
 * D8 mobile (< 1024px): the modal full-screen sheet (Radix Dialog from Task 7.3: focus trap, Esc, aria-hidden page,
 * scroll lock). Opening and closing keep the history entry in step (ChatRoot), so Back closes it.
 */
export function ChatSheet({ open, instant }: { open: boolean; instant: boolean }) {
  const chat = useChatApi();
  const c = chatCopy(chat.info.first);
  return (
    <Sheet open={open} onOpenChange={(next) => !next && chat.requestClose()}>
      <SheetContent
        side="fullscreen"
        title={c.asideLabel}
        closeLabel="Close chat"
        bodyClassName="p-0"
        data-chat-sheet=""
        {...(instant ? { 'data-instant': '' } : {})}
        // The input, not the first button, gets the focus (D8).
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          const input = document.querySelector<HTMLTextAreaElement>('[data-chat-input]');
          (input && !input.disabled ? input : document.querySelector<HTMLElement>('[data-chat-log]'))?.focus({ preventScroll: true });
        }}
        // An open source quote closes before the sheet does.
        onEscapeKeyDown={(e) => {
          if (chat.dismissQuote()) e.preventDefault();
        }}
        // Radix would focus its trigger; there is none (the openers are in the static page): go back to the opener.
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          restoreFocus(openStore.getOpener());
        }}
      >
        <ChatBody />
      </SheetContent>
    </Sheet>
  );
}
