// D4/D8: desktop = a non-modal aside that pushes the page; below 1024px a modal full-screen sheet. chat.css pushes the
// page at the same breakpoint.
export const DESKTOP_QUERY = '(min-width: 1024px)';

export type ChatMode = 'aside' | 'sheet';

export const modeFor = (isDesktop: boolean): ChatMode => (isDesktop ? 'aside' : 'sheet');
