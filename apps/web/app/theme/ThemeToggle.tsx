import { useSyncExternalStore } from 'react';
import { PixelIcon } from './PixelIcon';
import { getServerThemeSnapshot, getThemeSnapshot, subscribeTheme, toggleTheme } from './theme';

/**
 * D23: two states only, instant switch (D10), choice remembered. The accessible name states the action
 * ("Switch to light theme" while dark), so no aria-pressed is needed. The icon shows the theme you will get.
 */
export function ThemeToggle() {
  const theme = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getServerThemeSnapshot);
  // null = prerendered HTML / first hydration pass: the real theme is only known on the client.
  const label = theme === null ? 'Switch theme' : `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`;

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={label}
      title={label}
      className="px-corners inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center border-0 p-0 text-fg-strong [--px-fill:var(--bg2)] hover:text-bg hover:[--px-fill:var(--fg-strong)]"
    >
      {/* Both icons are in the prerendered HTML; CSS picks one from data-theme, so it is right before hydration. */}
      <span className="inline-flex dark:hidden">
        <PixelIcon name="moon" />
      </span>
      <span className="hidden dark:inline-flex">
        <PixelIcon name="sun" />
      </span>
    </button>
  );
}
