/**
 * Inline <head> script (D23): runs before first paint so the prerendered page never flashes the wrong theme.
 * Order: valid `localStorage.theme` (light|dark), else the system setting, else light. Every browser API sits in
 * try/catch (blocked storage throws on access; matchMedia may be missing). It only touches `data-theme` on <html>.
 *
 * Plain ES5 string on purpose: it is injected as-is and must not depend on the bundle. Keep it in sync with
 * `parseTheme`/`systemTheme` in theme.ts (theme-script.test.ts runs this exact string).
 */
export const THEME_SCRIPT: string = `(function(){var t=null;try{var s=localStorage.getItem('theme');if(s==='light'||s==='dark')t=s}catch(e){}if(!t){try{t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}catch(e){t='light'}}document.documentElement.dataset.theme=t})();`;
