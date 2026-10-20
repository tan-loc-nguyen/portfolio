import type { Route } from './+types/home';
import { ThemeToggle } from '../theme/ThemeToggle';

export const meta: Route.MetaFunction = () => [
  { title: 'Portfolio' },
  { name: 'description', content: 'Portfolio.' },
];

// Placeholder: Task 7.2 replaces this with the corpus-driven sections.
export default function Home() {
  return (
    <>
      <header className="border-b-2 border-line">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-5 py-3">
          <span className="font-heading text-2xl text-fg-strong">
            <span className="text-accent" aria-hidden="true">
              &gt;
            </span>{' '}
            portfolio
          </span>
          <ThemeToggle />
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-5 py-12">
        <h1 className="text-7xl [text-shadow:0_0_6px_var(--glow)]">Portfolio</h1>
        <p className="mt-4 max-w-[52ch] text-base">
          Work in progress. This page only proves the foundation: Solarized tokens, two self-hosted fonts and a theme
          that follows your system until you choose.
        </p>
        <section className="mt-8 bg-bg2 p-4 text-fg-on-bg2" aria-label="Placeholder">
          <h2 className="text-3xl">Ask</h2>
          <p className="mt-2 text-sm">Text on a panel uses the panel colour, which keeps AA contrast.</p>
        </section>
        <p className="mt-4 text-sm text-muted">Secondary text sits on the page background only.</p>
      </main>
    </>
  );
}
