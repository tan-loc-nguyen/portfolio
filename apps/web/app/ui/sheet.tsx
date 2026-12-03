import * as Dialog from '@radix-ui/react-dialog';
import type { ComponentProps, ReactNode } from 'react';
import { PixelIcon } from '../theme/PixelIcon';
import { Button } from './button';
import { cn } from './cn';

// Modal sheet: Radix Dialog, the only import site (lazy-loaded).
export const Sheet = Dialog.Root;
export const SheetTrigger = Dialog.Trigger;

type SheetContentProps = Omit<ComponentProps<typeof Dialog.Content>, 'title'> & {
  /** right = desktop side panel; fullscreen = mobile; center = a box from 1024px, full screen below. */
  side?: 'right' | 'fullscreen' | 'center';
  /** Accessible name, shown as the header. */
  title: ReactNode;
  /** Optional aria-describedby text under the header. */
  description?: ReactNode;
  /** Close button accessible name (default "Close"). */
  closeLabel?: string;
  /** Replaces the default body padding. */
  bodyClassName?: string;
};

export function SheetContent({ side = 'right', title, description, closeLabel = 'Close', bodyClassName, className, children, ...props }: SheetContentProps) {
  return (
    <Dialog.Portal>
      <Dialog.Overlay data-slot="sheet-overlay" className="px-sheet-overlay" />
      <Dialog.Content
        data-slot="sheet-content"
        data-side={side}
        // Radix aria-hides the page but does not set this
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
        <div data-slot="sheet-body" className={cn('min-h-0 flex-1', bodyClassName ?? 'px-4 pb-4')}>
          {children}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  );
}
