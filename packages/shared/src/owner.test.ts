import { describe, expect, it } from 'vitest';
import type { CorpusDoc } from './corpus/schema';
import { firstName, ownerName } from './owner';

const profile = (name: string) => ({ frontmatter: { type: 'profile', name } }) as unknown as CorpusDoc;

describe('firstName', () => {
  it('is the first word of the profile name, never empty', () => {
    expect(firstName('Alex Example')).toBe('Alex');
    expect(firstName('  Sam   Rivera ')).toBe('Sam');
    expect(firstName('Madonna')).toBe('Madonna');
    expect(firstName('   ')).toBe('the owner');
  });
});

describe('ownerName', () => {
  it('is the first name from the profile document', () => {
    expect(ownerName([{ frontmatter: { type: 'skills' } } as unknown as CorpusDoc, profile('Sam Rivera')])).toBe('Sam');
  });
  it('throws without a profile document', () => {
    expect(() => ownerName([])).toThrow(/no profile/);
  });
});
