import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkContent } from './check.ts';
import { tempRoot } from './testkit.ts';

const cleanups: Array<() => void> = [];
const temp = (opts?: Parameters<typeof tempRoot>[0]) => {
  const t = tempRoot(opts);
  cleanups.push(t.cleanup);
  return t;
};
afterEach(() => cleanups.splice(0).forEach((c) => c()));

const example = { data: 'example' } as const;
const personal = { data: 'personal' } as const;

describe('content:check --example (what pnpm test runs)', () => {
  it('passes for the committed content and example', () => {
    expect(checkContent(temp().l, example)).toEqual({ errors: [], warnings: [] });
  });

  it('fails for each missing or broken content file, naming it', () => {
    const { l } = temp();
    rmSync(l.systemPrompt);
    writeFileSync(l.uiCopy, 'site: [unclosed');
    writeFileSync(l.funFacts, '{');
    writeFileSync(join(l.genericChecks, 'off-topic.yaml'), 'not: a list');
    const errors = checkContent(l, example).errors.join('\n');
    expect(errors).toContain('content/assistant/system-prompt.md is missing');
    expect(errors).toContain('content/assistant/ui-copy.yaml: invalid YAML');
    expect(errors).toContain('content/game/fun-facts.json: invalid JSON');
    expect(errors).toContain('off-topic.yaml: must be a YAML list of cases');
  });

  it('checks the citation-marker instructions: committed, not empty, showing the syntax, with known placeholders only', () => {
    const { l } = temp();
    const errors = () => checkContent(l, example).errors.join('\n');
    rmSync(l.citationMarkers);
    expect(errors()).toContain('content/assistant/citation-markers.md is missing');
    writeFileSync(l.citationMarkers, '\n');
    expect(errors()).toContain('content/assistant/citation-markers.md: is empty');
    writeFileSync(l.citationMarkers, 'Cite your sources about {{name}}.\n');
    expect(errors()).toContain('citation-markers.md: must show the marker syntax');
    writeFileSync(l.citationMarkers, 'Write [[slug]] for {{nmae}}.\n');
    expect(errors()).toContain('citation-markers.md: unknown placeholder {{nmae}}');
  });

  it('fails when the fun-facts sources do not match the facts', () => {
    const { l } = temp();
    writeFileSync(l.funFactsSources, '# sources\n\n1. https://example.org\n');
    expect(checkContent(l, example).errors.join('\n')).toMatch(/content\/game\/fun-facts\.sources\.md: 1 numbered source line\(s\) for \d+ fact/);
  });

  it('the example needs its checks too (not a warning)', () => {
    const { l } = temp();
    rmSync(join(l.example, 'checks'), { recursive: true });
    expect(checkContent(l, example).errors.join('\n')).toContain('data/example/checks/ has no .yaml eval case file');
  });

  it('flags a case that removes a document the corpus does not have', () => {
    const { l } = temp();
    const file = join(l.example, 'checks/weakness.yaml');
    writeFileSync(file, readFileSync(file, 'utf8').replace('withoutDocs: [how-i-work]', 'withoutDocs: [no-such-doc]'));
    expect(checkContent(l, example).errors.join('\n')).toContain('withoutDocs names "no-such-doc"');
  });

  it('flags a case id used in both the generic and the data checks', () => {
    const { l } = temp();
    writeFileSync(join(l.example, 'checks/dup.yaml'), '- id: off-topic-poem\n  category: off_topic\n  question: Another poem?\n');
    expect(checkContent(l, example).errors.join('\n')).toMatch(/duplicate case id "off-topic-poem"/);
  });
});

describe('no code in content/ or data/', () => {
  it.each(['content/assistant/x.ts', 'content/game/run.sh', 'data/example/corpus/helper.mjs', 'data/example/checks/gen.py', 'content/Upper.JS'])('%s is an error', (path) => {
    const { l, root } = temp();
    writeFileSync(join(root, path), 'x');
    expect(checkContent(l, example).errors.join('\n')).toContain(`${path} is a code file`);
  });

  it('data/personal is scanned in personal mode only', () => {
    const { l } = temp({ personal: true });
    writeFileSync(join(l.personal, 'corpus/x.js'), 'x');
    expect(checkContent(l, example).errors).toEqual([]);
    expect(checkContent(l, personal).errors.join('\n')).toContain('data/personal/corpus/x.js is a code file');
  });
});

describe('content:check (personal)', () => {
  it('fails when data/personal is missing, with the cp command', () => {
    const { errors } = checkContent(temp().l, personal);
    expect(errors).toEqual([expect.stringContaining('data/personal/ is missing. Create it with `cp -r data/example data/personal`')]);
  });

  it('passes for a copy of the example', () => {
    expect(checkContent(temp({ personal: true }).l, personal)).toEqual({ errors: [], warnings: [] });
  });

  it('needs corpus/profile.md and says what goes in it', () => {
    const { l } = temp({ personal: true });
    rmSync(join(l.personal, 'corpus/profile.md'));
    expect(checkContent(l, personal).errors.join('\n')).toMatch(/data\/personal\/corpus\/profile\.md is missing: it holds the name, tagline, email/);
  });

  it('reports a profile without the required fields, per field, without echoing its text', () => {
    const { l } = temp({ personal: true });
    writeFileSync(join(l.personal, 'corpus/profile.md'), '---\ntype: profile\ntitle: Someone SECRET-TITLE\n---\nBody\n');
    const errors = checkContent(l, personal).errors.join('\n');
    for (const field of ['name', 'tagline', 'email']) expect(errors).toContain(field);
    expect(errors).toContain('data/personal/corpus/profile.md');
    expect(errors).not.toContain('SECRET-TITLE');
  });

  it('needs a document besides the profile', () => {
    const { l } = temp({ personal: true });
    for (const f of ['experience-acme', 'experience-globex', 'how-i-work', 'project-wishlists', 'skills']) rmSync(join(l.personal, `corpus/${f}.md`));
    expect(checkContent(l, personal).errors.join('\n')).toContain('needs at least one document besides profile.md');
  });

  it('reports an invalid document by file and rule (a bad month)', () => {
    const { l } = temp({ personal: true });
    const file = join(l.personal, 'corpus/experience-acme.md');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/start: .*/, 'start: January 2023'));
    expect(checkContent(l, personal).errors.join('\n')).toMatch(/data\/personal\/corpus\/experience-acme\.md: .*start/);
  });

  it('personal checks are a warning normally and an error for a release', () => {
    const { l } = temp({ personal: true });
    rmSync(join(l.personal, 'checks'), { recursive: true });
    const normal = checkContent(l, personal);
    expect(normal.errors).toEqual([]);
    expect(normal.warnings.join('\n')).toContain('data/personal/checks/ has no .yaml eval case file');
    const release = checkContent(l, { data: 'personal', release: true });
    expect(release.errors.join('\n')).toContain('data/personal/checks/ has no .yaml eval case file');
    expect(release.warnings).toEqual([]);
  });

  it('an empty checks directory counts as none', () => {
    const { l } = temp({ personal: true });
    rmSync(join(l.personal, 'checks'), { recursive: true });
    mkdirSync(join(l.personal, 'checks'));
    expect(checkContent(l, { data: 'personal', release: true }).errors.join('\n')).toContain('has no .yaml');
  });
});

describe('release checks per eval mode (spec 7.5)', () => {
  const withoutPersonalChecks = () => {
    const { l } = temp({ personal: true });
    rmSync(join(l.personal, 'checks'), { recursive: true });
    return l;
  };

  it('--evals none (no release flag) needs no personal checks', () => {
    expect(checkContent(withoutPersonalChecks(), { data: 'personal' }).errors).toEqual([]);
  });

  it('pick needs cases only for the picked categories: generic ones count', () => {
    const l = withoutPersonalChecks();
    expect(checkContent(l, { data: 'personal', release: true, categories: ['attack', 'off_topic'] }).errors).toEqual([]);
  });

  it('pick names each picked category that has no case', () => {
    const errors = checkContent(withoutPersonalChecks(), { data: 'personal', release: true, categories: ['attack', 'fact', 'weakness'] }).errors;
    expect(errors).toEqual([expect.stringMatching(/no eval case for the picked categor(y|ies): fact, weakness.*data\/personal\/checks/)]);
  });

  it('pick counts the personal cases', () => {
    const { l } = temp({ personal: true });
    expect(checkContent(l, { data: 'personal', release: true, categories: ['fact', 'weakness'] }).errors).toEqual([]);
  });
});

describe('mixed icon groups (a warning)', () => {
  const withGroups = (groups: string) => {
    const { l } = temp();
    const file = join(l.example, 'corpus/skills.md');
    const text = readFileSync(file, 'utf8');
    writeFileSync(file, text.replace(/groups:[\s\S]*?\n---\n/, `groups:\n${groups}---\n`));
    return checkContent(l, example);
  };

  it('warns for a group where some tags have an icon and others do not, naming the file, group and tags', () => {
    const { errors, warnings } = withGroups('  - name: Languages\n    items:\n      - TypeScript\n      - Rust\n      - Go\n');
    expect(errors).toEqual([]);
    expect(warnings).toEqual([expect.stringMatching(/^data\/example\/corpus\/skills\.md: mixed icon group "Languages": Rust, Go have no icon/)]);
  });
  it('uses the singular for one tag', () => {
    expect(withGroups('  - name: L\n    items:\n      - Docker\n      - Go\n').warnings[0]).toContain('Go has no icon');
  });
  it('is quiet for a group with all icons, a group with none, and the committed example', () => {
    expect(withGroups('  - name: A\n    items:\n      - TypeScript\n      - react\n  - name: B\n    items:\n      - WebSocket\n      - SSE\n').warnings).toEqual([]);
    expect(checkContent(temp().l, example).warnings).toEqual([]);
  });
});
