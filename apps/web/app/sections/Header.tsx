import { openStore } from '../chat/openStore';
import { prefetchProps } from '../chat/prefetch';
import { ThemeToggle } from '../theme/ThemeToggle';
import { Button } from '../ui/button';

export type NavItem = { href: string; label: string };

/** Sticky header: plain anchor links (work without JS), the "ask" button (D4, only when the chat is wired up), then the theme toggle. */
export function Header({ name, items, chatEnabled = false }: { name: string; items: NavItem[]; chatEnabled?: boolean }) {
  return (
    <header className="sticky top-0 z-10 border-b-2 border-line bg-bg">
      <div className="mx-auto flex h-14 max-w-4xl items-center gap-x-2 px-4 sm:gap-x-4 sm:px-8">
        <span className="site-brand hidden font-heading text-2xl text-fg-strong min-[400px]:inline">
          <span className="text-accent" aria-hidden="true">
            &gt;
          </span>
          <span className="hidden sm:inline"> {name.toLowerCase().replace(/\s+/g, '.')}</span>
        </span>
        <nav aria-label="Page sections" className="ml-auto">
          <ul className="m-0 flex list-none gap-x-0 p-0 font-heading text-base min-[360px]:text-lg min-[400px]:text-xl sm:gap-x-3 sm:text-2xl">
            {items.map((item) => (
              <li key={item.href}>
                <a
                  href={item.href}
                  className="inline-block px-1 py-2 text-fg-strong underline-offset-4 hover:bg-fg-strong hover:text-bg sm:px-2"
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        {chatEnabled ? (
          <Button
            data-chat-opener="nav"
            className="hidden shrink-0 min-h-10! px-3! font-heading text-xl! md:inline-flex"
            {...prefetchProps}
            onClick={(e) => openStore.open(e.currentTarget)}
          >
            ask
          </Button>
        ) : null}
        <ThemeToggle />
      </div>
    </header>
  );
}
