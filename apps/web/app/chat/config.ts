/**
 * The public Edge Function addresses (D12, D28), read at build time. Only VITE_ variables reach the browser, and these two
 * are public by design:
 *  - VITE_FUNCTIONS_URL: the Supabase functions BASE URL (`https://<ref>.supabase.co/functions/v1`); each function is
 *    `${base}/<name>`. Unset = no chat: the page hides every chat entry point and shows the contact card (decision log, Task 8.2).
 *  - VITE_FUNCTIONS_REGION (optional): appended as `?forceFunctionRegion=<region>` to every call, so the function runs next
 *    to the database.
 * In `vite dev` with LOCAL_API_URL set, vite.config.ts points the base at the same-origin dev proxy (`/functions/v1`).
 */
const REGION = /^[a-z0-9-]+$/;

/** `${base}/${name}` (slashes joined safely) plus the region query; undefined when there is no base. Throws on a malformed region. */
export function functionUrl(name: string, base: string | undefined, region?: string | undefined): string | undefined {
  const root = base?.trim().replace(/\/+$/, '');
  if (!root) return undefined;
  const regionSlug = region?.trim();
  if (regionSlug && !REGION.test(regionSlug)) {
    throw new Error('VITE_FUNCTIONS_REGION must be a simple region slug such as eu-west-2 (lower-case letters, digits and hyphens)');
  }
  const url = `${root}/${name.replace(/^\/+/, '')}`;
  return regionSlug ? `${url}?forceFunctionRegion=${regionSlug}` : url;
}

/** Read lazily (not at import) so tests can stub the env; the bundler still inlines both values at build time. */
export const chatEndpoint = (): string | undefined => functionUrl('chat', import.meta.env.VITE_FUNCTIONS_URL, import.meta.env.VITE_FUNCTIONS_REGION);

export const chatEnabled = (endpoint: string | undefined = chatEndpoint()): boolean => Boolean(endpoint);
