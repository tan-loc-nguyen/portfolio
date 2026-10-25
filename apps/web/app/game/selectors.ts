// The two DOM selectors the game depends on (Task 9.2/9.3). Kept in a module with NO imports so the same file is used by the
// app (through platforms.ts) and by scripts/game-measure.ts, which runs under plain Node: the fixture generator can never
// measure a different set of elements than the game does.

/** What counts as a text-block platform (D31). The sections already use these tags, so no `data-platform` attribute is needed on today's markup. */
export const PLATFORM_SELECTOR = 'h1,h2,h3,[data-platform],p,li';
/** An element inside one of these is never a platform (nav, chat panel, the game's own UI; the footer is below the floor anyway). */
export const GAME_UI_SELECTOR = 'header, nav, aside, footer, [data-game-ui]';
