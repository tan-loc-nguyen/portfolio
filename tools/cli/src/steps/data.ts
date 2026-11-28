// Your own documents and eval cases: data/personal, copied from the example once and never written over.
import { cpSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkContent } from '@portfolio/content-tools';
import { checksDir, corpusDir, layout } from '@portfolio/content-tools/layout';
import { forForker, portfolioCommand } from '@portfolio/platform-tools/commands';
import { readState } from '@portfolio/platform-tools/state';
import { IncompleteError, type Context, type Step, type StepStatus } from '../step';
import { warnIfPersonalDataNotIgnored } from './github';
import { pagePreview } from './preview';

const markdown = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.md')).sort() : []);
const documents = (dir: string) => JSON.stringify(markdown(dir).map((name) => [name, readFileSync(join(dir, name), 'utf8')]));

// lstat: a link, even a broken one, is yours and is not copied over
const exists = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** Copied beside it, then renamed, so a half copy never passes for your data; false when `personal` turned up meanwhile. */
export function copyExample(example: string, personal: string, copy: typeof cpSync = cpSync): boolean {
  const staging = mkdtempSync(join(dirname(personal), '.personal-copy-'));
  try {
    copy(example, staging, { recursive: true });
    // looked at right before: a rename would replace an empty folder
    if (exists(personal)) return false;
    renameSync(staging, personal);
    return true;
  } finally {
    // gone already when it was renamed
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Your documents are still, byte for byte, those of the fictional example. */
function stillTheExample(root: string): boolean {
  const { personal, example } = layout(root);
  return documents(corpusDir(personal)) === documents(corpusDir(example));
}

/** What `content:check` finds in your data. */
const check = (root: string) => checkContent(layout(root), { data: 'personal' });

function report(ctx: Context): number {
  const { errors, warnings } = check(ctx.root);
  for (const warning of warnings) ctx.log(`warning: ${forForker(warning)}`);
  for (const error of errors) ctx.log(`  - ${forForker(error)}`);
  if (errors.length === 0) ctx.log('content:check passed.', 'success');
  else ctx.log(`content:check found ${errors.length} problem${errors.length === 1 ? '' : 's'}.`, 'error');
  return errors.length;
}

function explain(ctx: Context): void {
  const { personal } = layout(ctx.root);
  ctx.log('Edit these files so they are about you (data/personal is private: git ignores it):');
  ctx.log(`  data/personal/corpus/: ${markdown(corpusDir(personal)).join(', ') || 'no documents yet'}. Start with profile.md: your name, tagline, email, links and example questions.`);
  const hasChecks = existsSync(checksDir(personal));
  ctx.log(`  data/personal/checks/: the eval cases that name facts of your documents${hasChecks ? '' : ' (none yet: needed only to run every eval)'}. Change them with your documents, or the evals test the example person.`);
  ctx.log('data/README.md says what each file needs.');
}

export const dataStep: Step = {
  id: 'data',
  title: 'Your data',

  async detect(ctx): Promise<StepStatus> {
    if (!existsSync(corpusDir(layout(ctx.root).personal))) return 'todo';
    if (check(ctx.root).errors.length > 0) return 'partial';
    // unedited counts only when you chose to carry on with it
    return stillTheExample(ctx.root) && readState(ctx.root).steps.data !== 'done' ? 'partial' : 'done';
  },

  async run(ctx) {
    const { personal, example } = layout(ctx.root);
    ctx.log(!exists(personal) && copyExample(example, personal) ? 'Copied data/example to data/personal.' : 'data/personal is already there: nothing in it is changed.');
    await warnIfPersonalDataNotIgnored(ctx);
    explain(ctx);
    let problems = report(ctx);
    if (ctx.interactive && (await ctx.ui.confirm('Preview the page now? Edit data/personal while it runs; Ctrl+C stops it and comes back here.', false))) {
      // a page that would not run is often a file that is wrong, which the check below names
      await pagePreview(ctx).catch((error: unknown) => {
        if (!(error instanceof IncompleteError)) throw error;
        ctx.log(error.message);
      });
      problems = report(ctx);
    }
    if (problems > 0) throw new IncompleteError(`Fix what content:check found, then run this step again: \`${portfolioCommand('data')}\`.`);
    if (!stillTheExample(ctx.root)) return;
    const note = 'data/personal is still the example person, which a release to your site refuses.';
    if (!ctx.interactive) ctx.log(`WARNING: ${note}`);
    else if (!(await ctx.ui.confirm(`${note} Carry on without editing it now?`, false))) {
      throw new IncompleteError(`Edit your files, then run \`${portfolioCommand()}\` again, or this step alone: \`${portfolioCommand('data')}\`.`);
    }
  },
};
