import type { ComponentProps } from 'react';
import { cn } from './cn';

/**
 * The suggestion chip (D9): pressing it asks its question. It IS interactive, so it has pixel corners (D7). The plain
 * skill/tech tags in the Skills and Projects sections are not (ChipList: square, nothing to press).
 * Disabled while an answer is streaming (one request at a time).
 */
export function Chip({ className, type = 'button', ...props }: ComponentProps<'button'>) {
  return <button data-slot="chip" type={type} {...props} className={cn('px-corners px-chip', className)} />;
}
