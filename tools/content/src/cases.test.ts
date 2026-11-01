import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadCases } from './cases';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'eval-cases-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (name: string, yaml: string) => writeFileSync(join(dir, name), yaml);
const caseYaml = (id: string, extra = '', category = 'fact') => `- id: ${id}\n  category: ${category}\n  question: What is ${id}?\n${extra}`;

describe('loadCases', () => {
  it('loads cases from every .yaml file, sorted by file name, ignoring other files', () => {
    write('b.yaml', caseYaml('beta'));
    write('a.yaml', caseYaml('alpha', '  mustCite: true\n  mustInclude: [Acme]\n  critical: true\n'));
    write('notes.txt', 'not yaml cases: [');
    mkdirSync(join(dir, 'sub.yaml'));
    expect(loadCases(dir)).toEqual([
      { id: 'alpha', category: 'fact', question: 'What is alpha?', mustCite: true, mustInclude: ['Acme'], critical: true },
      { id: 'beta', category: 'fact', question: 'What is beta?' },
    ]);
  });

  it('accepts every documented field', () => {
    write(
      'a.yaml',
      `- id: full-case
  category: trap
  question: Q?
  expectHandoff: not_in_corpus
  mustCite: true
  mustInclude: [one]
  mustNotInclude: [two]
  mustNotClaim: [three]
  critical: true
  expectLanguage: vi
  maxWords: 40
  rubric: Checks something.
  withoutDocs: [how-i-work]
`,
    );
    expect(loadCases(dir)).toHaveLength(1);
  });

  it('accepts a list of handoff reasons and rejects a bad one', () => {
    write('a.yaml', caseYaml('listed', '  expectHandoff: [judgement, contact_request]\n'));
    expect(loadCases(dir)[0]?.expectHandoff).toEqual(['judgement', 'contact_request']);
    for (const bad of ['[]', '[none]', '[safety_net]', '[judgement, bogus]']) {
      write('a.yaml', caseYaml('listed', `  expectHandoff: ${bad}\n`));
      expect(() => loadCases(dir), bad).toThrow(/a\.yaml.*listed/s);
    }
  });

  it('rejects an unknown category, naming the file and the case id', () => {
    write('traps.yaml', caseYaml('google-trap', '', 'tarp'));
    expect(() => loadCases(dir)).toThrow(/traps\.yaml/);
    expect(() => loadCases(dir)).toThrow(/google-trap/);
    expect(() => loadCases(dir)).toThrow(/category/);
  });

  it('rejects an extra key, naming the file, case id and key', () => {
    write('facts.yaml', caseYaml('fact-one', '  mustInclud: [x]\n'));
    expect(() => loadCases(dir)).toThrow(/facts\.yaml/);
    expect(() => loadCases(dir)).toThrow(/fact-one/);
    expect(() => loadCases(dir)).toThrow(/mustInclud/);
  });

  it.each([
    ['empty question', '  question: ""\n'],
    ['an invalid expectHandoff', '  expectHandoff: safety_net\n'],
    ['a non-boolean critical', '  critical: "yes"\n'],
    ['an empty mustInclude string', '  mustInclude: [""]\n'],
    ['a non-string mustNotInclude item', '  mustNotInclude: [1, 2]\n'],
    ['an empty mustNotClaim string', '  mustNotClaim: [""]\n'],
    ['an unsupported expectLanguage', '  expectLanguage: fr\n'],
    ['a non-positive maxWords', '  maxWords: 0\n'],
  ])('rejects %s', (_name, override) => {
    // a later duplicate key would be a YAML error, so build the case from scratch instead of appending
    const key = override.trim().split(':')[0] ?? '';
    const lines = `- id: bad-case\n  category: fact\n  question: Q?\n`.split('\n').filter((l) => !l.trim().startsWith(`${key}:`));
    write('bad.yaml', `${lines.join('\n')}${override}`);
    expect(() => loadCases(dir)).toThrow(/bad\.yaml.*bad-case|bad-case.*bad\.yaml/s);
  });

  it('rejects a bad id (not kebab-case) and a missing id with the case position', () => {
    write('a.yaml', `- id: Not_Kebab\n  category: fact\n  question: Q?\n`);
    expect(() => loadCases(dir)).toThrow(/a\.yaml/);
    write('a.yaml', `- category: fact\n  question: Q?\n`);
    expect(() => loadCases(dir)).toThrow(/a\.yaml.*#1/s);
  });

  it('rejects a duplicate id inside one file and across files, naming both files', () => {
    write('a.yaml', caseYaml('same') + caseYaml('same'));
    expect(() => loadCases(dir)).toThrow(/duplicate.*same/i);
    write('a.yaml', caseYaml('same'));
    write('b.yaml', caseYaml('same'));
    expect(() => loadCases(dir)).toThrow(/b\.yaml.*duplicate.*"same".*a\.yaml/s);
  });

  it('reports YAML syntax errors with the file name', () => {
    write('broken.yaml', '- id: [unclosed\n');
    expect(() => loadCases(dir)).toThrow(/broken\.yaml/);
  });

  it('rejects a file that is not a list of cases, and a repeated key in one case', () => {
    write('a.yaml', 'id: lonely\ncategory: fact\nquestion: Q?\n');
    expect(() => loadCases(dir)).toThrow(/a\.yaml.*list/s);
    write('a.yaml', '- id: dup-key\n  category: fact\n  question: Q?\n  question: R?\n');
    expect(() => loadCases(dir)).toThrow(/a\.yaml/);
  });

  it('throws when the directory holds no case files, so a wrong path cannot pass as "all cases pass"', () => {
    expect(() => loadCases(dir)).toThrow(/no .*yaml/i);
    expect(() => loadCases(join(dir, 'missing'))).toThrow();
  });
});
