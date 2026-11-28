// The site address lives in three places that have to agree, so they are only ever written together.
import { portfolioCommand } from '@portfolio/platform-tools/commands';
import type { Github } from '@portfolio/platform-tools/github';
import type { Supabase } from '@portfolio/platform-tools/supabase';
import type { Vercel, VercelProject } from '@portfolio/platform-tools/vercel';
import { IncompleteError, UsageError } from './step';

export type OriginDeps = {
  github: Pick<Github, 'findRepo' | 'setVariable'>;
  vercel: Pick<Vercel, 'envNames' | 'envAdd'>;
  /** Made with the access token: function secrets go through the Management API. */
  supabase: Pick<Supabase, 'setFunctionSecrets' | 'poolerHost'>;
  repo: string;
  project: VercelProject;
  ref: string;
};

export type Write = { what: string; run(): Promise<unknown> };

/** Runs the writes in order; a failure says which got through, then `next()`. */
export async function writeInOrder(writes: Write[], next: () => string): Promise<void> {
  for (const [index, write] of writes.entries()) {
    try {
      await write.run();
    } catch (error) {
      const names = (list: Write[]) => list.map((w) => w.what).join(', ') || 'none';
      throw new IncompleteError(
        `${error instanceof Error ? error.message : String(error)}\nWritten: ${names(writes.slice(0, index))}.\nNot written: ${names(writes.slice(index))}.\n${next()}`,
      );
    }
  }
}

/** gh follows a rename or a transfer, so a saved name can lead to a repo nobody was shown: nothing is written to it. */
export function assertRepoName(found: { nameWithOwner: string }, repo: string): void {
  if (found.nameWithOwner.toLowerCase() !== repo.toLowerCase()) {
    throw new IncompleteError(
      `The saved GitHub repo ${repo} now leads to ${found.nameWithOwner} (renamed or transferred), so nothing was written. Run \`${portfolioCommand('github')}\` to choose your repo again, then run this again.`,
    );
  }
}

// as the URL parser writes them: it turns every other spelling of an IPv4 address into the dotted one
const THIS_MACHINE = /^(localhost|.*\.localhost|0\.0\.0\.0|127(\.\d{1,3}){3}|\[::1?\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\])$/;

/** The function matches the browser's Origin header exactly, so only `https://host[:port]` as a browser writes it works. */
export function assertSiteOrigin(url: string): void {
  let parsed: URL | undefined;
  try {
    parsed = new URL(url);
  } catch {
    parsed = undefined;
  }
  // the URL is not repeated: a mistyped one can hold a password
  if (parsed?.protocol !== 'https:' || parsed.origin !== url || /[*,]/.test(url)) {
    throw new UsageError('the site URL must be https://your-host, in lowercase, with no path and no trailing slash. Nothing was changed.');
  }
  // a trailing dot names the same host
  if (THIS_MACHINE.test(parsed.hostname.replace(/\.$/, ''))) {
    throw new UsageError('the site URL points at this machine, which no visitor can reach: pass the public address of your site. Nothing was changed.');
  }
}

export function siteOriginWrites(url: string, { github, vercel, supabase, repo, project, ref }: OriginDeps): Write[] {
  return [
    { what: 'the GitHub variable SITE_URL', run: () => github.setVariable(repo, 'production', 'SITE_URL', url) },
    // not sensitive: the build and `vercel pull` have to read it back
    { what: 'the Vercel variable SITE_URL', run: () => vercel.envAdd(project, 'SITE_URL', url, { sensitive: false }) },
    // last, because the live chat follows it at once
    { what: 'the function secret ALLOWED_ORIGINS', run: () => supabase.setFunctionSecrets(ref, { ALLOWED_ORIGINS: url }) },
  ];
}

/** GitHub SITE_URL, Vercel SITE_URL and the function's ALLOWED_ORIGINS in one action. `starting` runs just before the first write. */
export async function syncSiteOrigin(url: string, deps: OriginDeps, starting: () => void = () => {}): Promise<void> {
  assertSiteOrigin(url);
  const found = await deps.github.findRepo(deps.repo);
  if (!found) throw new IncompleteError(`This GitHub login cannot see ${deps.repo}. Nothing was written.`);
  assertRepoName(found, deps.repo);
  // asked before the first write: a missing Vercel CLI or a refused token must not leave the three disagreeing
  await deps.vercel.envNames(deps.project);
  await deps.supabase.poolerHost(deps.ref);
  starting();
  await writeInOrder(siteOriginWrites(url, deps), () => 'The site address is only partly updated. It is safe to run again: it writes all three.');
}
