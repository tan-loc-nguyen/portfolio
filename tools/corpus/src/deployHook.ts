/** Thrown when the Vercel deploy hook could not be triggered. Messages never contain the hook URL (it is a secret). */
export class DeployHookError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DeployHookError';
  }
}

type DeployHookOptions = {
  fetch?: typeof fetch;
  warn?: (message: string) => void;
  timeoutMs?: number;
};

const DEFAULT_TIMEOUT_MS = 10_000;

/** The name of the hook the Vercel step creates; its URL is read from Vercel when needed and never stored. */
export const DEPLOY_HOOK_NAME = 'corpus-release';

/**
 * Triggers a Vercel deploy hook (D21): `POST <hook URL>`, no auth header and no body; Vercel answers 2xx with
 * `{ job: { id, state, createdAt } }` (https://vercel.com/docs/deploy-hooks). The URL is a bearer secret: anyone
 * holding it can start builds. So it must be https, redirects are not followed (no secret is re-sent to another host),
 * and no error or log line ever contains it, the response body, or the underlying network error text.
 *
 * Vercel allows 60 triggers per hour per project; a 429 surfaces as an ordinary non-2xx error.
 * No URL: warns and returns without a request.
 */
export async function triggerDeployHook(url: string | null, { fetch: fetchFn = fetch, warn = console.warn, timeoutMs = DEFAULT_TIMEOUT_MS }: DeployHookOptions = {}): Promise<void> {
  if (!url) {
    warn('no deploy hook found, so the site was not rebuilt: create it with `pnpm portfolio vercel`, or start a deploy another way');
    return;
  }

  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    // fall through: handled with the scheme check so the message is the same and never echoes the value
  }
  if (parsed?.protocol !== 'https:') {
    throw new DeployHookError('the deploy hook URL must be an https URL');
  }

  let response: Response;
  try {
    response = await fetchFn(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new DeployHookError(`deploy hook request timed out after ${timeoutMs / 1000}s`);
    }
    throw new DeployHookError('deploy hook request failed: network error');
  }

  // Release the connection; the body (a job id) is not needed and is never read into a message.
  await response.body?.cancel().catch(() => {});

  if (response.status < 200 || response.status > 299) {
    throw new DeployHookError(`deploy hook responded ${response.status} ${response.statusText}`.trim());
  }
}
