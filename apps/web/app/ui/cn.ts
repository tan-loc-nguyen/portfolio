/** Joins class names, skipping falsy ones. Enough for these components: no conflict resolution (tailwind-merge). */
export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}
