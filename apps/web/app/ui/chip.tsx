import type { ComponentProps } from 'react';
import { cn } from './cn';

/**
 * The suggestion chip (D9): pressing it asks its question. It IS interactive, so it has pixel corners (D7). The
 * skill/tech tags in the Skills and Projects sections borrow only its corners (ChipList, `px-tag`: nothing to press).
 * Can be disabled (a native `disabled` button); the ask section hides its chips while the panel is open instead.
 */
export function Chip({ className, type = 'button', ...props }: ComponentProps<'button'>) {
  return <button data-slot="chip" type={type} {...props} className={cn('px-corners px-chip', className)} />;
}
