const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock']);

/** Whether this key press closes the how-to-play box: any real key, not Esc (it exits), a lone modifier, a shortcut or a repeat. */
export function closesHelp(e: { key: string; repeat: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): boolean {
  if (e.repeat || e.key === 'Escape' || MODIFIERS.has(e.key)) return false;
  return !(e.ctrlKey || e.metaKey || e.altKey);
}
