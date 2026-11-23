import { readState } from '@portfolio/platform-tools/state';
import { confirmed, IncompleteError, type Step } from '../step';

const ACCOUNTS = [
  { name: 'GitHub', url: 'https://github.com/signup', clicks: 'Sign up with your email and verify it. The free plan is enough.' },
  { name: 'Supabase', url: 'https://supabase.com/dashboard/sign-up', clicks: 'Click "Continue with GitHub". If it asks for an organization, create one on the Free plan.' },
  { name: 'Vercel', url: 'https://vercel.com/signup', clicks: 'Choose the Hobby plan, then "Continue with GitHub".' },
];

export const accountsStep: Step = {
  id: 'accounts',
  title: 'Accounts',
  // nothing on this machine shows that an account exists, so the record of your yes is all there is
  detect: async (ctx) => (readState(ctx.root).steps.accounts === 'done' ? 'done' : 'todo'),
  async run(ctx, flags) {
    ctx.log('You need three accounts. Open each link, then come back:');
    for (const { name, url, clicks } of ACCOUNTS) ctx.log(`  ${name}: ${url}\n    ${clicks}`);
    if (!(await confirmed(ctx, flags, 'Do you have all three accounts?', false))) throw new IncompleteError('Create the missing accounts, then run this step again.');
  },
};
