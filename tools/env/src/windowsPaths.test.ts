// Windows' path.relative and join answer with backslashes: the scanner still reports `/` paths and still skips itself.
import { describe, expect, it, vi } from 'vitest';

vi.mock('node:path', async (importOriginal) => {
  const path = await importOriginal<typeof import('node:path')>();
  return { ...path, relative: path.win32.relative, sep: path.win32.sep };
});

import { sourceFiles } from './scan.ts';
import { fakeRepo } from './testkit.ts';

describe('paths on Windows', () => {
  it('lists source files with /, and leaves tools/env out', () => {
    const root = fakeRepo({ 'apps/web/a.ts': '', 'tools/env/src/z.ts': '', 'tools/other/b.ts': '' });
    expect(sourceFiles(root)).toEqual(['apps/web/a.ts', 'tools/other/b.ts']);
  });
});
