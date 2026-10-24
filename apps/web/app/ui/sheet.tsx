import * as Dialog from '@radix-ui/react-dialog';
import type { ComponentProps, ReactNode } from 'react';
import { PixelIcon } from '../theme/PixelIcon';
import { Button } from './button';
import { cn } from './cn';

/*
 * The modal sheet (D8, D20): Radix Dialog, restyled. This module is the ONLY place the dialog library is imported, and
 * nothing in the prerendered page imports it: Task 8.2 loads it with React.lazy on first open, so the initial JS stays
 * within budget (the library is about 15 KB gzipped).
 *
 * What Radix gives: focus moves in and is trapped, Esc and the overlay close it, focus returns to the trigger, the
 * rest of the page is aria-hidden and scroll-locked, the title names the dialog (aria-labelledby).
 *   <Sheet><SheetTrigger asChild><Button>Open</Button></SheetTrigger>
 *     <SheetContent title="Chat" description="..." side="right">...</SheetContent></Sheet>
 */
export const Sheet = Dialog.Root;
export const SheetTrigger = Dialog.Trigger;
export const SheetClose = Dialog.Close;

export type SheetContentProps = Omit<ComponentProps<typeof Dialog.Content>, 'title'> & {
  /** right = a side panel (desktop); fullscreen = covers the viewport (mobile). */
  side?: 'right' | 'fullscreen';
  /** The dialog's accessible name, shown as the header. */
  title: ReactNode;
  /** Optional accessible description (aria-describedby), shown under the header. */
  description?: ReactNode;
  /** The accessible name of the close button (default "Close"). */
  closeLabel?: string;
  /** Replaces the default padding of the body (a body that lays itself out edge to edge). */
  bodyClassName?: string;
};

export function SheetContent({ side = 'right', title, description, closeLabel = 'Close', bodyClassName, className, children, ...props }: SheetContentProps) {
  return (
    <Dialog.Portal>
      <Dialog.Overlay data-slot="sheet-overlay" className="px-sheet-overlay" />
      <Dialog.Content
        data-slot="sheet-content"
        data-side={side}
        // Radix hides the rest of the page with aria-hidden but does not set this; it states what the pattern is.
        aria-modal="true"
        {...(description ? {} : { 'aria-describedby': undefined })}
        {...props}
        className={cn('px-sheet', className)}
      >
        <header className="flex items-center gap-3 p-4">
          <Dialog.Title className="m-0 font-heading text-3xl text-fg-strong">{title}</Dialog.Title>
          <Dialog.Close asChild>
            <Button size="icon" aria-label={closeLabel} className="ml-auto shrink-0">
              <PixelIcon name="x" />
            </Button>
          </Dialog.Close>
        </header>
        {description && <Dialog.Description className="m-0 px-4 pb-2 text-fg-on-bg2">{description}</Dialog.Description>}
        <div className={cn('min-h-0 flex-1', bodyClassName ?? 'px-4 pb-4')}>{children}</div>
      </Dialog.Content>
    </Dialog.Portal>
  );
}
