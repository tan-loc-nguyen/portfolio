import { describe, expect, it } from 'vitest';
import { createMarkerParser } from './markers';

const SLUGS = ['profile', 'experience-acme'];
const CAP = 'experience-acme'.length + 4;

/** Pushes each chunk, then ends; the visible text and the cited slugs in order. */
function run(chunks: string[], slugs: readonly string[] = SLUGS): { text: string; cited: string[] } {
  const parser = createMarkerParser(slugs);
  let text = '';
  const cited: string[] = [];
  for (const chunk of chunks) {
    const out = parser.push(chunk);
    text += out.text;
    cited.push(...out.cited);
  }
  return { text: text + parser.end().text, cited };
}

describe('createMarkerParser', () => {
  it('marker split at every index of the chunk', () => {
    const input = 'Alex works at Acme.[[experience-acme]] Done.';
    for (let i = 0; i <= input.length; i++) {
      expect(run([input.slice(0, i), input.slice(i)]), `split at ${i}`).toEqual({ text: 'Alex works at Acme. Done.', cited: ['experience-acme'] });
    }
    expect(run([...input])).toEqual({ text: 'Alex works at Acme. Done.', cited: ['experience-acme'] });
  });

  it('two adjacent markers', () => {
    expect(run(['Both.[[profile]][[experience-acme]] End.'])).toEqual({ text: 'Both. End.', cited: ['profile', 'experience-acme'] });
  });

  it('unknown slug dropped and uncited', () => {
    expect(run(['A.[[project-x]] B.[[]] C.[[ profile ]] D.[[Profile]]'])).toEqual({ text: 'A. B. C. D.', cited: [] });
  });

  it('unclosed marker at end is dropped', () => {
    for (const tail of ['[[', '[[prof', '[[profile', '[[profile]']) {
      expect(run([`Text.${tail}`]), tail).toEqual({ text: 'Text.', cited: [] });
    }
  });

  it('triple bracket', () => {
    // the last two open the marker and the first two close it: the odd one out on each side is plain text
    expect(run(['A [[[profile]]] B'])).toEqual({ text: 'A [] B', cited: ['profile'] });
    expect(run([...'A [[[profile]] B'])).toEqual({ text: 'A [ B', cited: ['profile'] });
    expect(run(['[[prof[[profile]]'])).toEqual({ text: 'prof', cited: ['profile'] });
  });

  it('marker at the very start', () => {
    expect(run(['[[profile]]Alex.'])).toEqual({ text: 'Alex.', cited: ['profile'] });
  });

  it('text with single brackets is untouched', () => {
    const input = 'arr[0], [1] and [profile] with a[b[0]] and x ] y [';
    for (let i = 0; i <= input.length; i++) expect(run([input.slice(0, i), input.slice(i)]), `split at ${i}`).toEqual({ text: input, cited: [] });
  });

  it('over-long [[ run is released as text after the cap, minus brackets', () => {
    const long = 'this is not a marker at all, only a long run';
    const parser = createMarkerParser(SLUGS);
    let seen = '';
    let fed = '';
    for (const ch of `[[${long}`) {
      fed += ch;
      seen += parser.push(ch).text;
      // never more than the cap held back
      expect(fed.length - seen.length - (seen === '' ? 0 : 2)).toBeLessThanOrEqual(CAP);
    }
    expect(seen).toBe(long);
    // its closing brackets are removed too, at every split
    const input = `x [[${long}]] y ]] z`;
    for (let i = 0; i <= input.length; i++) expect(run([input.slice(0, i), input.slice(i)]), `split at ${i}`).toEqual({ text: `x ${long} y ]] z`, cited: [] });
    // one character longer than the longest slug, and a marker right after a released run
    expect(run(['[[experience-acmeX]] ok[[profile]]'])).toEqual({ text: 'experience-acmeX ok', cited: ['profile'] });
    // a single ] inside or at the end of a released run stays
    expect(run([`[[${long}] a`])).toEqual({ text: `${long}] a`, cited: [] });
    expect(run([`[[${long}]`])).toEqual({ text: `${long}]`, cited: [] });
    // a later line's ]] is ordinary text again
    expect(run([`[[${long}\na[b[0]]`])).toEqual({ text: `${long}\na[b[0]]`, cited: [] });
  });

  it('answer of only markers yields empty text and citations', () => {
    expect(run(['[[profile]][[experience-acme]]'])).toEqual({ text: '', cited: ['profile', 'experience-acme'] });
  });

  it.each([
    ['[[[[profile]]profile]]', '[profile]]', ['profile']],
    ['[[[[]]experience-acme]] a', '[experience-acme]] a', []],
    ['[[[[[[[[', '[', []],
    ['x [[[[[[profile]] y', 'x [ y', ['profile']],
    ['[[[profile]][[[profile]]', '[', ['profile', 'profile']],
  ])('a marker cannot be rebuilt in the visible text: %s', (input, text, cited) => {
    for (let i = 0; i <= input.length; i++) expect(run([input.slice(0, i), input.slice(i)]), `split at ${i}`).toEqual({ text, cited });
    expect(run([...input])).toEqual({ text, cited });
  });

  it('property: whatever is fed, however it is split, no prefix of the visible text holds [[', () => {
    // mulberry32, seeded: a failure names its case and repeats
    let seed = 7;
    const random = (n: number): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
    };
    const atoms = ['[', '[', '[', '[[', ']', ']', ']]', 'profile', 'experience-acme', '[[profile]]', 'x', ' ', '\n', 'a long run that is no marker'];
    for (let round = 0; round < 4000; round++) {
      const input = Array.from({ length: 1 + random(14) }, () => atoms[random(atoms.length)]).join('');
      const chunks: string[] = [];
      for (let at = 0; at < input.length; ) {
        const size = 1 + random(7);
        chunks.push(input.slice(at, at + size));
        at += size;
      }
      const parser = createMarkerParser(SLUGS);
      let seen = '';
      const cited: string[] = [];
      for (const chunk of chunks) {
        const out = parser.push(chunk);
        seen += out.text;
        cited.push(...out.cited);
        expect(seen.includes('[['), `round ${round}: ${JSON.stringify(chunks)}`).toBe(false);
      }
      seen += parser.end().text;
      expect(seen.includes('[['), `round ${round} at the end: ${JSON.stringify(chunks)}`).toBe(false);
      // the split changes nothing
      expect({ text: seen, cited }, `round ${round}: ${JSON.stringify(chunks)}`).toEqual(run([input]));
    }
  });

  it('with no known slug every short marker is still removed', () => {
    expect(run(['a[[]] [x] b'], [])).toEqual({ text: 'a [x] b', cited: [] });
  });
});
