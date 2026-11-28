import type { Action, Step } from '../step';
import { accountsStep } from './accounts';
import { dataStep } from './data';
import { deployStep } from './deploy';
import { domainAction } from './domain';
import { evalKeyAction } from './evalKey';
import { githubStep } from './github';
import { loginStep } from './login';
import { previewAction } from './preview';
import { reviewAction } from './review';
import { providerStep } from './provider';
import { releaseStep, rollbackAction } from './release';
import { secretsStep } from './secrets';
import { checkAction, statusAction } from './status';
import { supabaseStep } from './supabase';
import { toolsStep } from './tools';
import { vercelStep } from './vercel';

/** The wizard, in order. The logins come before the GitHub repo, which needs gh to be logged in. */
export const STEPS: Step[] = [toolsStep, accountsStep, loginStep, githubStep, supabaseStep, vercelStep, providerStep, secretsStep, dataStep, releaseStep, deployStep];

/** What the menu does besides the steps, each with a command of its own. */
export const ACTIONS: Action[] = [previewAction, rollbackAction, reviewAction, statusAction, checkAction, domainAction, evalKeyAction];
