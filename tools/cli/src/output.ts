// What the CLI says, in the same layout as its prompts: wrapped, spaced and coloured at a terminal, plain text elsewhere.
import { box, log, spinner } from '@clack/prompts';

export type Level = 'info' | 'success' | 'warn' | 'error' | 'step' | 'done';
type Drawn = Level | 'detail';

type Spin = { start(message: string): void; stop(message: string): void; error(message: string): void; clear(): void };

export type Renderer = {
  /** At a terminal. `spaced` leaves an empty line above. */
  line(level: Drawn, text: string, spaced: boolean): void;
  /** In a script or CI. */
  plain(level: Drawn, text: string): void;
  spinner(): Spin;
};

export type TaskOptions = { /** Leaves no line behind: for a check whose result is said next. */ quiet?: boolean };

const WIDEST = 96;
/** Longer than this, a message is split into its sentences. */
const LONG = 160;
// a command in backticks stays whole, so it can be copied
const WORDS = /`[^`\n]*`[^\s`]*|[^\s`]+|`|\s+/g;

function wrapLine(line: string, width: number): string[] {
  // columns of a table would be torn apart
  if (line.length <= width || /\S {2,}\S/.test(line)) return [line];
  const indent = /^\s*/.exec(line)![0];
  const lines: string[] = [];
  let current = indent;
  let gap = '';
  for (const part of line.slice(indent.length).match(WORDS) ?? []) {
    if (/^\s+$/.test(part)) {
      gap = part;
      continue;
    }
    if (current.trim() !== '' && current.length + gap.length + part.length > width) {
      lines.push(current);
      current = indent + part;
    } else current += gap + part;
    gap = '';
  }
  return [...lines, current];
}

export const wrap = (text: string, width: number): string => text.split('\n').flatMap((line) => wrapLine(line, width)).join('\n');

/** A sentence ends at `. ` before a capital; backticked text is skipped over. */
function sentences(line: string): string {
  return line.replace(/(`[^`]*`)|([.?!]) (?=[A-Z])/g, (match, code: string | undefined, end: string | undefined) => code ?? (end ? `${end}\n` : match));
}

export const tidy = (text: string, width: number): string => wrap(text.split('\n').map((line) => (line.length > LONG ? sentences(line) : line)).join('\n'), width);

export function levelOf(line: string, level?: Level): Drawn {
  if (level) return level;
  if (/^\s*warning:/i.test(line)) return 'warn';
  return /^\s/.test(line) ? 'detail' : 'info';
}

const draws: Record<Drawn, (text: string, spaced: boolean) => void> = {
  info: (text, spaced) => log.info(text, { spacing: spaced ? 1 : 0 }),
  success: (text, spaced) => log.success(text, { spacing: spaced ? 1 : 0 }),
  warn: (text, spaced) => log.warn(text, { spacing: spaced ? 1 : 0 }),
  error: (text, spaced) => log.error(text, { spacing: spaced ? 1 : 0 }),
  step: (text, spaced) => log.step(text, { spacing: spaced ? 1 : 0 }),
  detail: (text, spaced) => log.message(text, { spacing: spaced ? 1 : 0 }),
  done: (text) => box(text, 'Done', { contentPadding: 2, width: 'auto', rounded: true }),
};

export const clackRenderer: Renderer = {
  line: (level, text, spaced) => draws[level](text, spaced),
  plain: (level, text) => (level === 'error' ? console.error(text) : console.log(text)),
  spinner: () => spinner(),
};

export type Output = ReturnType<typeof createOutput>;

type Options = { terminal: boolean; columns: number; draw?: Renderer };

export function createOutput({ terminal, columns, draw = clackRenderer }: Options) {
  const width = Math.max(20, Math.min(columns - 4, WIDEST));
  /** Lines logged while a spinner turns: printed through it, they would tear it. */
  let held: Array<() => void> | null = null;

  function write(line: string, given?: Level): void {
    const level = levelOf(line, given);
    if (!terminal) return draw.plain(level, line);
    // the layout spaces messages itself
    const text = line.replace(/^\n+|\n+$/g, '').replace(/^\s*warning:/i, 'Warning:');
    if (text.trim() === '') return;
    draw.line(level, tidy(text, width), level !== 'detail');
  }

  return {
    log(line: string, level?: Level): void {
      if (held) held.push(() => write(line, level));
      else write(line, level);
    },
    /** A spinner while `run` waits. `run` must not ask anything or hand the terminal to another program. */
    async task<T>(message: string, run: () => Promise<T>, { quiet = false }: TaskOptions = {}): Promise<T> {
      if (!terminal || held) return run();
      const turning = draw.spinner();
      const waiting: Array<() => void> = [];
      held = waiting;
      turning.start(message);
      let failed = true;
      try {
        const value = await run();
        failed = false;
        return value;
      } finally {
        if (failed) turning.error(message);
        else if (quiet) turning.clear();
        else turning.stop(message);
        held = null;
        for (const say of waiting) say();
      }
    },
  };
}

/** The one output of this process: the spinner and everything said meanwhile must go through the same one. */
export const terminalOutput = createOutput({ terminal: Boolean(process.stdout.isTTY), columns: process.stdout.columns ?? 80 });
