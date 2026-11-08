import { techIconId } from '@portfolio/shared';
import { cn } from '../ui/cn';
import { Icon } from '../ui/icons/Icon';
import { isIconName } from '../ui/icons/icons.config';

/**
 * Plain list of short labels (skills, tech). Not interactive: the chip's stepped corners on a 1px border, nothing to press.
 * With `icons` (Skills only), a tag with a registered icon shows it, 24px, inside the same box left of the text; when a
 * group has any icon, all its tags share the taller box (px-tag-icon).
 */
export function ChipList({ items, label, icons = false }: { items: readonly string[]; label: string; icons?: boolean }) {
  const iconOf = (item: string) => {
    const id = icons ? techIconId(item) : undefined;
    return isIconName(id) ? id : undefined;
  };
  const tall = items.some((item) => iconOf(item) !== undefined);
  return (
    <ul aria-label={label} className="m-0 flex list-none flex-wrap gap-2 p-0">
      {items.map((item) => {
        const icon = iconOf(item);
        return (
          <li key={item} className={cn('px-corners px-tag text-sm text-fg-strong', tall && 'px-tag-icon')}>
            {icon ? <Icon name={icon} /> : null}
            {item}
          </li>
        );
      })}
    </ul>
  );
}
