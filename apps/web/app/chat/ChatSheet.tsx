import { useEffect } from 'react';
import { Sheet, SheetContent } from '../ui/sheet';
import { ChatBody } from './ChatBody';
import { useChatApi } from './ChatContext';
import { chatCopy } from './copy';
import { openStore } from './openStore';
import { visualViewportVars } from './viewport';

/**
 * D8 mobile (< 1024px): the modal full-screen sheet (Radix Dialog from Task 7.3: focus trap, Esc, aria-hidden page,
 * scroll lock). Opening and closing keep the history entry in step (ChatRoot), so Back closes it.
 */
export function ChatSheet({ open, instant, noPing }: { open: boolean; instant: boolean; noPing: boolean }) {
  const chat = useChatApi();
  const c = chatCopy(chat.info.first);

  // The on-screen keyboard shrinks the VISUAL viewport (iOS Safari does not resize the layout viewport): the sheet
  // follows it through --vvh/--vv-top (chat.css; fallback 100dvh), so the composer stays above the keyboard.
  // Needs a real-device check (no keyboard in the test browsers).
  useEffect(() => {
    const vv = window.visualViewport;
    if (!open || !vv) return;
    const root = document.documentElement;
    const apply = () => {
      const v = visualViewportVars(vv);
      if (!v) return;
      // visualViewport scroll fires continuously while the page is pinched or panned: write only what changed
      if (root.style.getPropertyValue('--vvh') !== v.height) root.style.setProperty('--vvh', v.height);
      if (root.style.getPropertyValue('--vv-top') !== v.top) root.style.setProperty('--vv-top', v.top);
    };
    apply();
    vv.addEventListener('resize', apply);
    vv.addEventListener('scroll', apply);
    return () => {
      vv.removeEventListener('resize', apply);
      vv.removeEventListener('scroll', apply);
      root.style.removeProperty('--vvh');
      root.style.removeProperty('--vv-top');
    };
  }, [open]);

  return (
    <Sheet open={open} onOpenChange={(next) => !next && chat.requestClose()}>
      <SheetContent
        side="fullscreen"
        title={c.asideLabel}
        closeLabel={c.closeLabel}
        bodyClassName="p-0"
        data-chat-sheet=""
        {...(instant ? { 'data-instant': '' } : {})}
        {...(noPing ? { 'data-no-ping': '' } : {})}
        // The input, not the first button, gets the focus (D8).
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          // ChatBody already moved the focus for a user's open; a remount (resize) keeps whatever has it
          if (!openStore.takeFocus()) return;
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
          chat.restoreFocus();
        }}
      >
        <ChatBody />
      </SheetContent>
    </Sheet>
  );
}
