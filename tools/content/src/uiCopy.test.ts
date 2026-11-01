import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { UiCopySchema } from './uiCopy.ts';
import { LAYOUT } from './layout.ts';

const committed = () => parse(readFileSync(LAYOUT.uiCopy, 'utf8')) as Record<string, Record<string, string>>;
const problems = (value: unknown) => {
  const r = UiCopySchema.safeParse(value);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};

describe('ui-copy.yaml', () => {
  it('the committed file is valid', () => {
    expect(problems(committed())).toEqual([]);
  });

  it('a missing key, an unknown key and an empty string are errors', () => {
    const missing = committed();
    delete missing['chat']!['closeLabel'];
    expect(problems(missing).join()).toContain('chat.closeLabel');
    expect(problems({ ...committed(), extra: {} }).join()).toMatch(/extra|unrecognized/i);
    const empty = committed();
    empty['ask']!['cta'] = '';
    expect(problems(empty).join()).toContain('ask.cta: must not be empty');
  });

  it('a placeholder is allowed only where the code supplies it', () => {
    const bad = committed();
    bad['chat']!['closeLabel'] = 'Close {{name}}';
    bad['notices']!['tooLong'] = 'Too long for {{name}}';
    bad['site']!['footer'] = '{{year}} {{fullname}}';
    const found = problems(bad).join('\n');
    expect(found).toContain('chat.closeLabel: unknown placeholder {{name}}');
    expect(found).toContain('notices.tooLong: unknown placeholder {{name}}');
    expect(found).toContain('site.footer: unknown placeholder {{fullname}}');
  });

  it('a half-written placeholder is an error', () => {
    const bad = committed();
    bad['header']!['askLabel'] = 'Ask {{ name }} now';
    expect(problems(bad).join()).toContain('header.askLabel');
  });
});
