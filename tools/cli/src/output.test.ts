import { describe, expect, it } from 'vitest';
import { createOutput, levelOf, tidy, wrap, type Renderer } from './output';

/** Records what would be drawn, in order. */
function recorder() {
  const drawn: string[] = [];
  const draw: Renderer = {
    line: (level, text, spaced) => void drawn.push(`${level}${spaced ? '' : '+'}|${text}`),
    plain: (level, text) => void drawn.push(`plain:${level}|${text}`),
    spinner: () => ({
      start: (message) => void drawn.push(`spin|${message}`),
      stop: (message) => void drawn.push(`spun|${message}`),
      error: (message) => void drawn.push(`spin failed|${message}`),
      clear: () => void drawn.push('spin cleared'),
    }),
  };
  return { drawn, draw };
}

describe('wrap', () => {
  it('breaks at spaces and never inside a line that fits', () => {
    expect(wrap('one two three four', 9)).toBe('one two\nthree\nfour');
    expect(wrap('short', 40)).toBe('short');
  });

  it('keeps a command in backticks and a long URL whole, so both can be copied', () => {
    expect(wrap('run `npm run portfolio -- check` now', 12)).toBe('run\n`npm run portfolio -- check`\nnow');
    const url = 'https://supabase.com/dashboard/account/tokens';
    expect(wrap(`open ${url} now`, 10).split('\n')).toContain(url);
  });

  it('keeps the indent on the lines it continues, and leaves columns alone', () => {
    expect(wrap('  - one two three', 9)).toBe('  - one\n  two\n  three');
    const row = 'case          category    result of a long table row';
    expect(wrap(row, 20)).toBe(row);
  });
});

describe('tidy', () => {
  it('puts each sentence of a long block on its own line', () => {
    const block = `${'A domain serves one Vercel project at a time. '.repeat(2)}If another project has it, remove it there first. This never moves a domain.`;
    expect(tidy(block, 200).split('\n')).toEqual([
      'A domain serves one Vercel project at a time.',
      'A domain serves one Vercel project at a time.',
      'If another project has it, remove it there first.',
      'This never moves a domain.',
    ]);
  });

  it('leaves a short message on one line, and never splits inside backticks, a version or a domain', () => {
    expect(tidy('Done. All good.', 80)).toBe('Done. All good.');
    const long = `Use \`a. B\` with version 1.2.3 on www.example.com ${'and more words '.repeat(12)}here.`;
    expect(tidy(long, 400)).toBe(long);
  });
});

describe('levelOf', () => {
  it('takes the level given, else reads a warning, else an indented line is a detail', () => {
    expect(levelOf('Live: https://x', 'success')).toBe('success');
    expect(levelOf('warning: CI on main is failure')).toBe('warn');
    expect(levelOf('WARNING: data/personal is not ignored')).toBe('warn');
    expect(levelOf('  profile.md: your name')).toBe('detail');
    expect(levelOf('origin is me/site')).toBe('info');
  });
});

describe('createOutput', () => {
  it('without a terminal prints every line exactly as given', () => {
    const { drawn, draw } = recorder();
    const out = createOutput({ terminal: false, columns: 20, draw });
    const long = 'warning: a very long line that is not wrapped. Not split either.';
    out.log(long);
    out.log('oh no', 'error');
    expect(drawn).toEqual([`plain:warn|${long}`, 'plain:error|oh no']);
  });

  it('at a terminal wraps, spaces and levels each message, without the blank lines the layout adds itself', () => {
    const { drawn, draw } = recorder();
    const out = createOutput({ terminal: true, columns: 20, draw });
    out.log('\nSetup is complete.', 'success');
    out.log('warning: CI on main is failure');
    out.log('  - first');
    expect(drawn).toEqual(['success|Setup is complete.', 'warn|Warning: CI on main\nis failure', 'detail+|  - first']);
  });

  it('shows a spinner while a task runs, and holds back what is logged until it stops', async () => {
    const { drawn, draw } = recorder();
    const out = createOutput({ terminal: true, columns: 80, draw });
    const value = await out.task('Creating the project', async () => {
      out.log('noted while waiting');
      return 7;
    });
    expect(value).toBe(7);
    expect(drawn).toEqual(['spin|Creating the project', 'spun|Creating the project', 'info|noted while waiting']);
  });

  it('marks a failed task, still prints what it held, and passes the error on', async () => {
    const { drawn, draw } = recorder();
    const out = createOutput({ terminal: true, columns: 80, draw });
    await expect(
      out.task('Creating', async () => {
        out.log('half way');
        throw new Error('refused');
      }),
    ).rejects.toThrow('refused');
    expect(drawn).toEqual(['spin|Creating', 'spin failed|Creating', 'info|half way']);
  });

  it('a quiet task that fails leaves no line either: its caller says what matters, or nothing', async () => {
    const { drawn, draw } = recorder();
    const out = createOutput({ terminal: true, columns: 80, draw });
    await expect(out.task('Counting', async () => { throw new Error('not there yet'); }, { quiet: true })).rejects.toThrow('not there yet');
    expect(drawn).toEqual(['spin|Counting', 'spin cleared']);
  });

  it('a quiet task leaves no line behind, and a task inside a task starts no second spinner', async () => {
    const { drawn, draw } = recorder();
    const out = createOutput({ terminal: true, columns: 80, draw });
    await out.task('Checking', () => out.task('Inner', async () => 1), { quiet: true });
    expect(drawn).toEqual(['spin|Checking', 'spin cleared']);
  });

  it('without a terminal a task just runs', async () => {
    const { drawn, draw } = recorder();
    await createOutput({ terminal: false, columns: 80, draw }).task('Creating', async () => 1);
    expect(drawn).toEqual([]);
  });
});
