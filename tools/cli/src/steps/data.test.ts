// The data step on a throwaway clone that holds the committed content and example only: the real data/personal is never read.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { workspaceRoot } from '@portfolio/platform-tools/run';
import { writeState } from '@portfolio/platform-tools/state';
import { afterEach, describe, expect, it } from 'vitest';
import { IncompleteError } from '../step';
import { failed, fakeContext, fakeGit, removeTempRoots, tempRoot, type FakeOptions } from '../testkit';
import { copyExample, dataStep } from './data';

afterEach(removeTempRoots);

const PROFILE = 'data/personal/corpus/profile.md';

function clone(): string {
  const root = tempRoot();
  for (const dir of ['content', 'data/example']) cpSync(join(workspaceRoot(), dir), join(root, dir), { recursive: true });
  return root;
}
const context = (options: FakeOptions = {}) => fakeContext({ root: clone(), interactive: false, ...options });
const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');
/** The forker's own words in the profile. */
const edit = (root: string) => writeFileSync(join(root, PROFILE), read(root, PROFILE).replaceAll('Alex Example', 'Sam Forker'));
const run = (result: ReturnType<typeof context>) => dataStep.run(result.ctx, {}).then(() => undefined, (e: unknown) => e as Error);

describe('data step', () => {
  it('copies data/example to data/personal when it is missing, says what to edit, and checks it', async () => {
    const result = context();
    expect(await run(result)).toBeUndefined();
    expect(read(result.ctx.root, PROFILE)).toBe(read(result.ctx.root, 'data/example/corpus/profile.md'));
    expect(existsSync(join(result.ctx.root, 'data/personal/checks/facts.yaml'))).toBe(true);
    expect(result.output()).toMatch(/Copied data\/example to data\/personal/);
    expect(result.output()).toMatch(/data\/personal\/corpus.*profile\.md.*data\/personal\/checks/s);
    expect(result.output()).toMatch(/content:check passed/);
    // non-interactive: it cannot ask, so it says it
    expect(result.output()).toMatch(/still the example/);
  });

  it('never writes over a data/personal that is there', async () => {
    const result = context();
    await run(result);
    edit(result.ctx.root);
    const mine = read(result.ctx.root, PROFILE);
    expect(await run(result)).toBeUndefined();
    expect(read(result.ctx.root, PROFILE)).toBe(mine);
    expect(result.output()).not.toMatch(/still the example(?![\s\S]*already there)[\s\S]*Copied/);
    expect(result.output()).toMatch(/already there: nothing in it is changed/);
  });

  it('a content:check problem leaves the step unfinished and lists it', async () => {
    const result = context();
    await run(result);
    rmSync(join(result.ctx.root, PROFILE));
    const error = await run(result);
    expect(error).toBeInstanceOf(IncompleteError);
    expect(result.output()).toMatch(/profile\.md is missing/);
    expect(error?.message).toMatch(/content:check.*npm run portfolio -- data/s);
  });

  it('warns when git does not ignore data/personal', async () => {
    const git = fakeGit({}, { 'check-ignore -q data/personal/': failed('', 1) });
    const result = context({ git: git.git });
    await run(result);
    expect(result.output()).toMatch(/WARNING: data\/personal is not ignored/);
  });

  it('offers the page preview, with No as the default, and asks before carrying on with the example', async () => {
    const result = context({ interactive: true, answers: [false, false] });
    const error = await run(result);
    expect(result.asked.map((a) => [a.kind, a.initial])).toEqual([['confirm', false], ['confirm', false]]);
    expect(result.asked[0]?.message).toMatch(/Preview the page now/);
    expect(result.asked[1]?.message).toMatch(/still the example/);
    expect(error).toBeInstanceOf(IncompleteError);
  });

  it('a yes carries on with the example', async () => {
    const result = context({ interactive: true, answers: [false, true] });
    expect(await run(result)).toBeUndefined();
  });

  it('asks nothing about the example once the profile is yours', async () => {
    const result = context({ interactive: true, answers: [false] });
    mkdirSync(join(result.ctx.root, 'data'), { recursive: true });
    cpSync(join(result.ctx.root, 'data/example'), join(result.ctx.root, 'data/personal'), { recursive: true });
    edit(result.ctx.root);
    expect(await run(result)).toBeUndefined();
    expect(result.asked).toHaveLength(1);
  });

  it('a preview that was taken is checked again afterwards', async () => {
    const root = clone();
    const result = fakeContext({
      root,
      answers: [true],
      node: async () => ({ stdout: '', stderr: '', code: 0 }),
      // the user edits while the preview runs, and breaks a file
      start: () => {
        rmSync(join(root, PROFILE));
        return { label: 'web page', done: Promise.resolve(0), stop: () => {}, kill: () => {} };
      },
    });
    const bin = join(root, 'apps/web/node_modules/@react-router/dev');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'package.json'), '{"bin":{"react-router":"bin.js"}}');
    const error = await dataStep.run(result.ctx, {}).catch((e: unknown) => e as Error);
    expect(result.output()).toMatch(/profile\.md is missing/);
    expect(error).toBeInstanceOf(Error);
  });

  it('detect: todo without data, partial while it is wrong or still the example, done once it is yours', async () => {
    const result = context();
    expect(await dataStep.detect(result.ctx)).toBe('todo');
    await run(result);
    expect(await dataStep.detect(result.ctx)).toBe('partial');
    edit(result.ctx.root);
    expect(await dataStep.detect(result.ctx)).toBe('done');
    rmSync(join(result.ctx.root, PROFILE));
    expect(await dataStep.detect(result.ctx)).toBe('partial');
  });

  // someone who said "carry on with the example" is not asked at every start
  it('detect trusts a recorded choice to carry on with the example', async () => {
    const result = context();
    await run(result);
    writeState(result.ctx.root, { steps: { data: 'done' } });
    expect(await dataStep.detect(result.ctx)).toBe('done');
  });
});

// a half copy left at data/personal would pass for your data on the next run, and never be completed
describe('copying the example', () => {
  const source = () => {
    const root = clone();
    return { root, from: join(root, 'data/example'), to: join(root, 'data/personal') };
  };
  const beside = (root: string) => readdirSync(join(root, 'data')).sort();

  it('leaves nothing behind when the copy stops part way', () => {
    const { root, from, to } = source();
    const partial: typeof cpSync = (_from, target) => {
      mkdirSync(join(String(target), 'corpus'), { recursive: true });
      throw new Error('disk full');
    };
    expect(() => copyExample(from, to, partial)).toThrow('disk full');
    expect(beside(root)).toEqual(['example']);
  });

  it('puts a whole copy in place', () => {
    const { root, from, to } = source();
    expect(copyExample(from, to)).toBe(true);
    expect(read(root, PROFILE)).toBe(read(root, 'data/example/corpus/profile.md'));
    expect(beside(root)).toEqual(['example', 'personal']);
  });

  // a rename would replace an empty folder without a word
  it.each(['an empty folder', 'a folder with files'])('never replaces %s that appeared while it was copying', (kind) => {
    const { root, from, to } = source();
    const meanwhile: typeof cpSync = (source_, target, options) => {
      cpSync(source_, target, options);
      mkdirSync(to);
      if (kind === 'a folder with files') writeFileSync(join(to, 'mine.md'), 'mine');
    };
    expect(copyExample(from, to, meanwhile)).toBe(false);
    expect(readdirSync(to)).toEqual(kind === 'a folder with files' ? ['mine.md'] : []);
    expect(beside(root)).toEqual(['example', 'personal']);
  });
});
