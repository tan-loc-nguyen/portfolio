import { cn } from '../cn';
import type { IconName } from './icons.config';

/**
 * A pixel icon from the sprite (public/icons.svg, built by `pnpm icons`): one request, nothing in the JS bundle. The
 * fixed width and height reserve the space before the sprite loads. Colour is `currentColor`, so it follows the text it
 * sits in. Without `label` it is decoration (hidden from assistive tech); with one it is an image with that name.
 */
export function Icon({ name, size = 24, label, className }: { name: IconName; size?: number; label?: string; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      fill="currentColor"
      shapeRendering="crispEdges"
      focusable="false"
      className={cn('inline-block flex-none', className)}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      <use href={`/icons.svg#${name}`} />
    </svg>
  );
}
