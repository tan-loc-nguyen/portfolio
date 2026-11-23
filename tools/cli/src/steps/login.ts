// The three logins. Each runs on the real terminal and is checked again afterwards.
import { portfolioCommand, SETUP_COMMAND, toolCommand } from '@portfolio/platform-tools/commands';
import { CliError, CliTimeoutError, ToolMissingError } from '@portfolio/platform-tools/run';
import { IncompleteError, type Context, type Step, type StepStatus } from '../step';

type Service = { name: string; command: string; loggedIn(ctx: Context): Promise<boolean>; login(ctx: Context): Promise<void> };

const SERVICES: Service[] = [
  { name: 'GitHub', command: toolCommand('gh', 'auth', 'login'), loggedIn: (ctx) => ctx.github.loggedIn(), login: (ctx) => ctx.github.login() },
  { name: 'Supabase', command: toolCommand('supabase', 'login'), loggedIn: (ctx) => ctx.supabase.loggedIn(), login: (ctx) => ctx.supabase.login() },
  { name: 'Vercel', command: toolCommand('vercel', 'login'), loggedIn: (ctx) => ctx.vercel.loggedIn(), login: (ctx) => ctx.vercel.login() },
];

/** `missing`: that CLI is not in the project. A timeout is returned: the answer is unknown, neither in nor out. */
async function check(service: Service, ctx: Context): Promise<'in' | 'out' | 'missing' | CliTimeoutError> {
  try {
    return (await service.loggedIn(ctx)) ? 'in' : 'out';
  } catch (error) {
    if (error instanceof ToolMissingError) return 'missing';
    if (error instanceof CliTimeoutError) return error;
    throw error;
  }
}

const couldNotCheck = (service: Service, timeout: CliTimeoutError) => `${service.name}: could not check; run \`${service.command}\` in a terminal, then this step again (${timeout.message}).`;

async function offerLogin(service: Service, ctx: Context): Promise<boolean> {
  if (!(await ctx.ui.confirm(`Log in to ${service.name} now? This runs \`${service.command}\``, true))) return false;
  try {
    await service.login(ctx);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    ctx.log(error.message);
  }
  const after = await check(service, ctx);
  if (after instanceof CliTimeoutError) ctx.log(couldNotCheck(service, after));
  return after === 'in';
}

export const loginStep: Step = {
  id: 'login',
  title: 'Log in',
  async detect(ctx): Promise<StepStatus> {
    let count = 0;
    for (const service of SERVICES) if ((await check(service, ctx)) === 'in') count++;
    if (count === SERVICES.length) return 'done';
    return count > 0 ? 'partial' : 'todo';
  },
  async run(ctx) {
    const pending: string[] = [];
    for (const service of SERVICES) {
      const state = await check(service, ctx);
      if (state === 'in') {
        ctx.log(`${service.name}: logged in.`);
        continue;
      }
      if (state instanceof CliTimeoutError) {
        ctx.log(couldNotCheck(service, state));
      } else if (state === 'missing') {
        ctx.log(
          `${service.name}: the ${service.name} CLI is not installed in this project, so the login cannot be checked. It comes with the project's dependencies: run \`${SETUP_COMMAND}\`. If it is still missing, your copy does not include it yet: get the latest version of the project.`,
        );
      } else if (!ctx.interactive) {
        // a login needs a person, so --yes does not start one
        ctx.log(`${service.name}: not logged in. Run \`${service.command}\` in a terminal, or \`${portfolioCommand()}\`, which offers it.`);
      } else if (await offerLogin(service, ctx)) {
        ctx.log(`${service.name}: logged in.`);
        continue;
      }
      pending.push(service.name);
    }
    if (pending.length > 0) throw new IncompleteError(`Not logged in or not checked: ${pending.join(', ')}.`);
  },
};
