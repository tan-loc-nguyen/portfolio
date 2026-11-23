// An unhandled error in an eval run can hold the request (corpus, question), and Node would print all of it.

/** The constructor's name: `name`, `message` and every other property may hold request text. */
function className(error: unknown): string {
  if (typeof error !== 'object' || error === null) return typeof error;
  try {
    const name: unknown = (error as { constructor?: { name?: unknown } }).constructor?.name;
    return typeof name === 'string' && /^[\w$]{1,64}$/.test(name) ? name : 'object';
  } catch {
    return 'object';
  }
}

const guarded = new WeakSet<NodeJS.Process>();

/** For the entry points that run evals: any unhandled error logs its class name only and exits 1. */
export function guardEvalProcess(proc: NodeJS.Process = process): void {
  if (guarded.has(proc)) return;
  guarded.add(proc);
  const stop = (error: unknown): void => {
    console.error(`eval stopped by an unhandled error: ${className(error)} (its details are not printed: they can hold the request)`);
    proc.exit(1);
  };
  proc.on('unhandledRejection', stop);
  proc.on('uncaughtException', stop);
}
