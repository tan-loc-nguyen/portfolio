import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUDGET_BYTES, collectScriptPaths, measure, measureLazy } from './size';

const HTML = `<head><link rel="modulepreload" href="/assets/a.js"/><link href="/assets/b.js" rel="modulepreload"/>
<link rel="stylesheet" href="/assets/x.css"/></head><body>
<script type="module" async="">import("/assets/c.js"); window.x = { url: "/assets/a.js" }; var y = "/fonts/f.woff2";</script>
<script type="module" src="/assets/d.js"></script></body>`;

describe('collectScriptPaths', () => {
  it('finds modulepreload links and the files the module script imports, once each, JS only', () => {
    expect(collectScriptPaths(HTML)).toEqual(['/assets/a.js', '/assets/b.js', '/assets/c.js', '/assets/d.js']);
  });
});

describe('measure', () => {
  function site(size: number): string {
    const dir = mkdtempSync(join(tmpdir(), 'size-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<link rel="modulepreload" href="/assets/a.js"/>');
    // random-looking bytes do not compress, so the gzip size is about the raw size
    writeFileSync(join(dir, 'assets/a.js'), randomBytes(size));
    return dir;
  }
  it('passes under the budget and fails over it', () => {
    expect(measure(site(1000), 5000).ok).toBe(true);
    const over = measure(site(6000), 5000);
    expect(over.ok).toBe(false);
    expect(over.files[0]?.path).toBe('/assets/a.js');
  });
  it('fails when the page loads no script at all (a broken parse must not look like a pass)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'size-'));
    writeFileSync(join(dir, 'index.html'), '<html></html>');
    expect(measure(dir).ok).toBe(false);
  });
  it('lazy chunks are listed but never part of the total or the verdict', () => {
    const dir = site(1000);
    writeFileSync(join(dir, 'assets/ChatRoot-x.js'), randomBytes(50_000));
    writeFileSync(join(dir, 'assets/style.css'), 'a{}');
    const report = measure(dir, 5000);
    expect(report.ok).toBe(true);
    expect(report.totalBytes).toBeLessThan(2000);
    const lazy = measureLazy(dir, report.files.map((f) => f.path));
    expect(lazy.map((f) => f.path)).toEqual(['/assets/ChatRoot-x.js']);
    expect(lazy[0]!.gzipBytes).toBeGreaterThan(40_000);
  });
  it('the budget is 130 KB', () => expect(BUDGET_BYTES).toBe(133120));
});
