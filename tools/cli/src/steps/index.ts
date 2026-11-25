import type { StepId } from '@portfolio/platform-tools/state';
import type { Step } from '../step';
import { accountsStep } from './accounts';
import { githubStep } from './github';
import { loginStep } from './login';
import { providerStep } from './provider';
import { secretsStep } from './secrets';
import { supabaseStep } from './supabase';
import { toolsStep } from './tools';
import { vercelStep } from './vercel';

/** The wizard, in order. The logins come before the GitHub repo, which needs gh to be logged in. */
export const STEPS: Step[] = [toolsStep, accountsStep, loginStep, githubStep, supabaseStep, vercelStep, providerStep, secretsStep];

/** The rest of the wizard: an entry counts as not built until a step with its id is in STEPS. */
export const PLANNED: Array<{ id: StepId; title: string }> = [
  { id: 'data', title: 'Your data' },
  { id: 'release', title: 'First release' },
  { id: 'deploy', title: 'First deploy' },
];
