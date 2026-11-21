// Windows' path.relative answers with backslashes: what the tools print and return still uses `/`, so messages match on every OS.
import { writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:path', async (importOriginal) => {
  const path = await importOriginal<typeof import('node:path')>();
  return { ...path, relative: path.win32.relative, sep: path.win32.sep };
});

import { buildContent } from './build.ts';
import { checkContent } from './check.ts';
import { tempRoot } from './testkit.ts';

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));
const temp = () => {
  const t = tempRoot();
  cleanups.push(t.cleanup);
  return t;
};

describe('paths on Windows', () => {
  it('content:build lists what it wrote with /', () => {
    expect(buildContent(temp().l).written).toContain('packages/shared/src/generated/prompt.ts');
  });

  it('content:check names a bad file with /', () => {
    const { l } = temp();
    writeFileSync(l.uiCopy, 'chat: [oops\n');
    expect(checkContent(l, { data: 'example' }).errors.join('\n')).toContain('content/assistant/ui-copy.yaml: invalid YAML');
  });
});
