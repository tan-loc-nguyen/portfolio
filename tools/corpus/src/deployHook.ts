/** Thrown when the Vercel deploy hook could not be triggered. Messages never contain the hook URL (it is a secret). */
export class DeployHookError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DeployHookError';
  }
}

export type DeployHookOptions = {
  fetch?: typeof fetch;
  warn?: (message: string) => void;
  timeoutMs?: number;
};

const ENV_NAME = 'VERCEL_DEPLOY_HOOK_URL';
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Triggers a Vercel deploy hook (D21): `POST <hook URL>`, no auth header and no body; Vercel answers 2xx with
 * `{ job: { id, state, createdAt } }` (https://vercel.com/docs/deploy-hooks). The URL is a bearer secret: anyone
 * holding it can start builds. So it only comes from the environment, must be https, redirects are not followed
 * (no secret is re-sent to another host), and no error or log line ever contains it, the response body, or the
 * underlying network error text (which can carry host names).
 *
 * Vercel allows 60 triggers per hour per project; a 429 surfaces as an ordinary non-2xx error.
 * Unset URL (normal for local use): warns and returns without a request.
 */
export async function triggerDeployHook(
  url: string | undefined = process.env[ENV_NAME],
  { fetch: fetchFn = fetch, warn = console.warn, timeoutMs = DEFAULT_TIMEOUT_MS }: DeployHookOptions = {},
): Promise<void> {
  if (!url) {
    warn(`${ENV_NAME} is not set: skipping the deploy hook. The site will not rebuild until a build is triggered another way.`);
    return;
  }

  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    // fall through: handled with the scheme check so the message is the same and never echoes the value
  }
  if (parsed?.protocol !== 'https:') {
    throw new DeployHookError(`${ENV_NAME} must be an https URL`);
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
