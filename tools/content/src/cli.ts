// pnpm content:build / pnpm content:check. Prints file names and problems, never file content.
import { ContentError, buildContent } from './build.ts';
import { checkContent } from './check.ts';
import { LAYOUT } from './layout.ts';

const USAGE = `usage:
  pnpm content:build                       validate content/ and data/example, write the git-ignored generated/ modules
  pnpm content:check [--example] [--release]  check your data/personal (default), or the committed data/example (--example);
                                           --release also requires data/personal/checks (what \`pnpm corpus release\` runs)`;

function main(argv: string[]): number {
  const [command, ...flags] = argv;
  if (command === 'build' && flags.length === 0) {
    try {
      const { written } = buildContent(LAYOUT);
      console.log(written.length === 0 ? 'content:build: up to date' : `content:build: wrote ${written.join(', ')}`);
      return 0;
    } catch (error) {
      if (!(error instanceof ContentError)) throw error;
      console.error(error.message);
      return 1;
    }
  }
  if (command === 'check' && flags.every((f) => f === '--example' || f === '--release')) {
    const example = flags.includes('--example');
    const release = flags.includes('--release');
    if (example && release) {
      console.error(`--example and --release cannot be combined\n${USAGE}`);
      return 2;
    }
    const { errors, warnings } = checkContent(LAYOUT, { data: example ? 'example' : 'personal', release });
    for (const w of warnings) console.warn(`warning: ${w}`);
    if (errors.length > 0) {
      console.error(`content:check failed (${errors.length} problem${errors.length === 1 ? '' : 's'}):\n${errors.map((e) => `  - ${e}`).join('\n')}`);
      return 1;
    }
    console.log(`content:check ok (content/ and data/${example ? 'example' : 'personal'}${release ? ', release' : ''})`);
    return 0;
  }
  console.error(USAGE);
  return 2;
}

process.exitCode = main(process.argv.slice(2));
