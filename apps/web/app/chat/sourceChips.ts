import type { Citation } from './chatReducer';

export type SourceChip = { citation: Citation; number: number };

/** One chip per page section: citations that resolve to the same anchor collapse into the first; the rest are kept as they are. Numbered 1..k. */
export function sourceChips(citations: readonly Citation[], exists: (anchor: string | null) => boolean): SourceChip[] {
  const seen = new Set<string | null>();
  const kept: Citation[] = [];
  for (const c of citations) {
    if (exists(c.anchor)) {
      if (seen.has(c.anchor)) continue;
      seen.add(c.anchor);
    }
    kept.push(c);
  }
  return kept.map((citation, i) => ({ citation, number: i + 1 }));
}
