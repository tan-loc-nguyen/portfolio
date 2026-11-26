// The entry of `npm run portfolio` (`pnpm portfolio`).
import { main } from './cli';
import { createContext } from './context';
import { ACTIONS, STEPS } from './steps';

process.exitCode = await main(process.argv.slice(2), {
  steps: STEPS,
  actions: ACTIONS,
  tty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  log: (line) => console.log(line),
  error: (line) => console.error(line),
  context: createContext,
});
