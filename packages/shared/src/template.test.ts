import { describe, expect, it } from 'vitest';
import { fillTemplate, placeholderProblems, placeholdersOf } from './template';

describe('placeholdersOf', () => {
  it('lists the {{word}} placeholders in order, repeats included', () => {
    expect(placeholdersOf("{{name}}'s {{x}} and {{name}}")).toEqual(['name', 'x', 'name']);
    expect(placeholdersOf('no placeholder, { name } or {{ name }}')).toEqual([]);
  });
});

describe('placeholderProblems', () => {
  it('accepts known placeholders only', () => {
    expect(placeholderProblems('Hi {{name}}', ['name'])).toEqual([]);
    expect(placeholderProblems('Hi {{nme}}', ['name'])).toEqual([expect.stringContaining('unknown placeholder {{nme}}')]);
    expect(placeholderProblems('Hi {{name}}', [])).toEqual([expect.stringContaining('allowed: none')]);
  });
  it('flags braces that are not a whole placeholder', () => {
    for (const bad of ['Hi {{ name }}', 'Hi {{name}', 'Hi {{name}}}}', 'Hi {{}}', 'Hi {{na-me}}']) {
      expect(placeholderProblems(bad, ['name']), bad).not.toEqual([]);
    }
    expect(placeholderProblems('a {single} brace', ['name'])).toEqual([]);
  });
});

describe('fillTemplate', () => {
  it('replaces every placeholder and takes the values literally', () => {
    expect(fillTemplate('{{a}}-{{b}}-{{a}}', { a: 'x', b: 3 })).toBe('x-3-x');
    expect(fillTemplate('{{a}}', { a: '$& $1 {{b}}' })).toBe('$& $1 {{b}}');
  });
  it('throws for a placeholder without a value (a programming error, never silent)', () => {
    expect(() => fillTemplate('{{a}} {{b}}', { a: 'x' })).toThrow('{{b}}');
  });
});
