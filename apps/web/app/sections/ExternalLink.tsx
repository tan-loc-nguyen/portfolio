import type { ReactNode } from 'react';

/** Plain text link (D6 hero links, project links): underlined, strong colour, instant hover. External = noopener. */
const LINK =
  'font-bold text-fg-strong underline decoration-2 underline-offset-4 hover:bg-fg-strong hover:text-bg';

export function TextLink({ href, external = false, children }: { href: string; external?: boolean; children: ReactNode }) {
  return (
    <a href={href} className={LINK} {...(external ? { rel: 'noopener noreferrer' } : {})}>
      {children}
    </a>
  );
}
