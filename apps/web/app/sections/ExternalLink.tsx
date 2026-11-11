import type { ReactNode } from 'react';
import { Icon } from '../ui/icons/Icon';
import type { IconName } from '../ui/icons/icons.config';

/** Plain text link (D6 hero links, project links): underlined, strong colour, instant hover. External = new tab, with noopener. */
const LINK =
  'font-bold text-fg-strong underline decoration-2 underline-offset-4 hover:bg-fg-strong hover:text-bg';

/**
 * With an icon the link is ONE unit (one hover, one focus ring): the underline is its bottom border, so it runs under
 * the icon too (1px below the icon's ink). The invisible ::before makes the hit area 40px high (-bottom-2.5: it is
 * measured from the padding box, inside the 2px border).
 */
const ICON_LINK =
  'relative inline-flex items-center gap-2 border-b-2 border-current font-bold leading-[22px] text-fg-strong before:absolute before:inset-x-0 before:-top-2 before:-bottom-2.5 hover:bg-fg-strong hover:text-bg';

export function TextLink({ href, external = false, icon, children }: { href: string; external?: boolean; icon?: IconName; children: ReactNode }) {
  return (
    <a href={href} className={icon ? ICON_LINK : LINK} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
      {icon ? <Icon name={icon} className="-my-px" /> : null}
      {children}
    </a>
  );
}
