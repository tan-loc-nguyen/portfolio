import { cn } from './cn';

/**
 * The dashed pixel ground line between sections (D5). A REAL element, not a CSS pseudo-element (D33): it is aria-hidden decoration
 * that the game still treats as a platform (`data-platform`), so the slime can stand on it. The game has no list of dividers: it
 * finds this element by the generic rule (app/game/visibleThings.ts), so removing a `<GroundLine />` removes its platform, and
 * adding one adds a platform, with no game code involved. Place it first in a `position: relative` parent; by default it spans the
 * parent's top edge (`.ground-line` in app.css). The footer's line is not a platform (the footer is excluded; the castle ground is the floor).
 */
export function GroundLine({ className }: { className?: string }) {
  return <div aria-hidden="true" data-platform="divider" className={cn('ground-line', className)} />;
}
