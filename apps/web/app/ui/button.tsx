import type { ComponentProps } from 'react';
import { cn } from './cn';
import { Icon } from './icons/Icon';
import type { IconName } from './icons/icons.config';

type Look = {
  /** primary = accent fill (the one action of a group); default = bordered. Both have the hard shadow (D7). */
  variant?: 'primary' | 'default';
  /** icon = a 40x40 square for a single glyph (give it an aria-label). */
  size?: 'md' | 'icon';
  /** A decorative leading icon (24px) in the same colour as the label: it follows hover and disabled with the text. */
  icon?: IconName;
};

export type ButtonProps = Look & ((ComponentProps<'button'> & { href?: undefined }) | (ComponentProps<'a'> & { href: string }));

/**
 * D7 pixel-cornered button: a <button>, or an <a> when it has an href (a link that looks like a button). Corners and
 * shadow come from `px-corners` pseudo-elements (ui/pixel.css), so the focus ring is never clipped. Disabled is the
 * native `disabled` attribute (out of the tab order, announced as dimmed), styled flat with a muted boundary.
 */
export function Button({ variant = 'default', size = 'md', icon, className, children, ...props }: ButtonProps) {
  const classes = cn('px-corners px-btn', variant === 'primary' ? 'px-btn-primary' : 'px-btn-default', size === 'icon' && 'px-btn-icon', className);
  const content = icon ? (
    <>
      <Icon name={icon} />
      {children}
    </>
  ) : (
    children
  );
  if (props.href !== undefined) return <a data-slot="button" {...(props as ComponentProps<'a'>)} className={classes}>{content}</a>;
  const { type = 'button', ...rest } = props as ComponentProps<'button'>;
  return <button data-slot="button" type={type} {...rest} className={classes}>{content}</button>;
}
