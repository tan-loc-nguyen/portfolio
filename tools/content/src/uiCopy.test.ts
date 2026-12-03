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

  it('the how-to-play box: every line is required, and only the "get to know" line may carry the name', () => {
    const keys = ['title', 'goalCastle', 'goalKnow', 'goalGems', 'move', 'jump', 'drop', 'exit', 'start', 'resume', 'close', 'reopen'];
    for (const k of keys) {
      const missing = committed();
      delete missing['game']![k];
      expect(problems(missing).join(), k).toContain(`game.${k}`);
    }
    expect(committed()['game']!['goalKnow']).toContain('{{name}}');
    const bad = committed();
    bad['game']!['goalGems'] = 'collect gems with {{name}}';
    bad['game']!['goalKnow'] = 'get to know {{name}} along the way.';
    expect(problems(bad).join('\n')).toContain('game.goalGems: unknown placeholder {{name}}');
    expect(problems(bad).join('\n')).not.toContain('game.goalKnow');
  });

  it('the experience details: both lines are required and take no placeholder', () => {
    for (const k of ['seeDetails', 'closeLabel']) {
      const missing = committed();
      delete missing['experience']![k];
      expect(problems(missing).join(), k).toContain(`experience.${k}`);
    }
    const bad = committed();
    bad['experience']!['seeDetails'] = 'see {{name}}';
    expect(problems(bad).join('\n')).toContain('experience.seeDetails: unknown placeholder {{name}}');
  });

  it('a half-written placeholder is an error', () => {
    const bad = committed();
    bad['header']!['askLabel'] = 'Ask {{ name }} now';
    expect(problems(bad).join()).toContain('header.askLabel');
  });
});
