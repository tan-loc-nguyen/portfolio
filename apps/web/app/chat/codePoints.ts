export const codePoints = (s: string): number => Array.from(s).length;

/** At most `max` code points (a textarea maxLength counts UTF-16 units, which cuts emoji text short). */
export const clampCodePoints = (s: string, max: number): string => {
  const points = Array.from(s);
  return points.length <= max ? s : points.slice(0, max).join('');
};
