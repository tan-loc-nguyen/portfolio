import { firstName } from '../chat/copy';
import { headerAskLabel } from '../copy';
import { openStore } from '../chat/openStore';
import { prefetchProps } from '../chat/prefetch';
import { ThemeToggle } from '../theme/ThemeToggle';
import { Button } from '../ui/button';

export type NavItem = { href: string; label: string };

/**
 * Sticky header. Plain anchor links (they work without JS), the theme toggle and the ask button (D4: the chat is reachable
 * from anywhere, so it is in the header at EVERY width, right-most; only when the chat is wired up).
 * From 768px: one row (brand, links, toggle, ask). Below that: row one has the brand (from 400px), the toggle and the compact `>_`
 * ask button, row two the links (no hamburger: nothing needs JS). Focus order stays links, toggle, ask at every
 * width; below 768px the links are only moved visually.
 */
export function Header({ name, items, chatEnabled = false }: { name: string; items: NavItem[]; chatEnabled?: boolean }) {
  const label = headerAskLabel(firstName(name));
  return (
    <header className="sticky top-0 z-10 border-b-2 border-line bg-bg md:h-[var(--site-header-h)]">
      <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-x-2 px-4 sm:gap-x-4 sm:px-8 md:h-full md:flex-nowrap">
        <span className="site-brand hidden font-heading text-2xl text-fg-strong min-[400px]:inline">
          <span className="text-accent" aria-hidden="true">
            &gt;
          </span>
          <span className="hidden sm:inline"> {name.toLowerCase().replace(/\s+/g, '.')}</span>
        </span>
        <nav aria-label="Page sections" className="order-last w-full pb-1 md:order-none md:ml-auto md:w-auto md:pb-0">
          <ul className="m-0 flex list-none justify-between gap-x-0 p-0 font-heading text-lg min-[400px]:text-xl md:justify-start md:gap-x-3 md:text-2xl">
            {items.map((item) => (
              <li key={item.href}>
                <a
                  href={item.href}
                  className="inline-flex min-h-10 items-center px-1 py-2 text-fg-strong underline-offset-4 hover:bg-fg-strong hover:text-bg md:inline-block md:min-h-0 md:px-2"
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-x-2 py-2 sm:gap-x-4 md:ml-0 md:py-0">
          <ThemeToggle />
          {chatEnabled ? (
            <Button
              data-chat-opener="nav"
              size="icon"
              aria-label={label}
              title={label}
              className="shrink-0 font-heading md:w-auto md:px-3"
              {...prefetchProps}
              onClick={(e) => openStore.open(e.currentTarget)}
            >
              {/* compact `>_` below 768px, the word "ask" from there on; the accessible name is the aria-label either way */}
              <span className="text-xl md:hidden" aria-hidden="true">
                &gt;_
              </span>
              <span className="hidden text-xl md:inline" aria-hidden="true">
                ask
              </span>
            </Button>
          ) : null}
        </div>
      </div>
    </header>
  );
}
