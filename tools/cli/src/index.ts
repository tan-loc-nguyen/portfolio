// The entry of `npm run portfolio` (`pnpm portfolio`).
import { main } from './cli';
import { createContext } from './context';
import { terminalOutput as output } from './output';
import { ACTIONS, STEPS } from './steps';

process.exitCode = await main(process.argv.slice(2), {
  steps: STEPS,
  actions: ACTIONS,
  tty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  log: (line, level) => output.log(line, level),
  error: (line) => output.log(line, 'error'),
  context: createContext,
});
