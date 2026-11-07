import { describe, expect, it } from 'vitest';
import type { Citation } from './chatReducer';
import { sourceChips } from './sourceChips';

const cite = (n: number, anchor: string | null, slug = `doc-${n}`): Citation => ({ type: 'citation', n, slug, anchor, citedText: `text ${n}` });
const all = () => true;

describe('sourceChips', () => {
  it('an empty list has no chips', () => expect(sourceChips([], all)).toEqual([]));

  it('citations that all point at one section collapse into the first', () => {
    const chips = sourceChips([cite(1, 'a'), cite(2, 'a'), cite(3, 'a')], all);
    expect(chips).toEqual([{ citation: cite(1, 'a'), number: 1 }]);
  });

  it('mixed anchors keep the first of each, in order of first appearance', () => {
    const chips = sourceChips([cite(1, 'b'), cite(2, 'a'), cite(3, 'b'), cite(4, 'c'), cite(5, 'a')], all);
    expect(chips.map((c) => c.citation.n)).toEqual([1, 2, 4]);
  });

  it('chips are numbered 1..k with no gaps, whatever the citation numbers', () => {
    const chips = sourceChips([cite(1, 'a'), cite(2, 'a'), cite(3, 'b'), cite(4, 'b'), cite(5, 'c')], all);
    expect(chips.map((c) => c.number)).toEqual([1, 2, 3]);
    expect(chips.map((c) => c.citation.n)).toEqual([1, 3, 5]);
  });

  it('a citation without an anchor is never merged (its quote is the point)', () => {
    const chips = sourceChips([cite(1, null), cite(2, null), cite(3, 'a'), cite(4, null)], (a) => a !== null);
    expect(chips.map((c) => c.citation.n)).toEqual([1, 2, 3, 4]);
  });

  it('a citation whose element is not on the page is never merged, even with a shared anchor', () => {
    const chips = sourceChips([cite(1, 'gone'), cite(2, 'gone'), cite(3, 'here'), cite(4, 'here')], (a) => a === 'here');
    expect(chips.map((c) => c.citation.n)).toEqual([1, 2, 3]);
    expect(chips.map((c) => c.number)).toEqual([1, 2, 3]);
  });

  it('does not mutate its input', () => {
    const input = [cite(1, 'a'), cite(2, 'a')];
    sourceChips(input, all);
    expect(input).toHaveLength(2);
  });
});
