/** A flag set to something other than '', '0' or 'false' (same rule as the corpus loader: `CI=false` is not CI). */
const isOn = (value: string | undefined): boolean => value !== undefined && value !== '' && !/^(0|false)$/i.test(value);

/** A CI or Vercel build ships the site, so it must ship the chat: SUPABASE_URL has to be an absolute https URL. */
export function assertFunctionsUrl(platform: { CI?: string | undefined; VERCEL?: string | undefined }, url: string | undefined): void {
  if (!isOn(platform.CI) && !isOn(platform.VERCEL)) return;
  const value = url?.trim() ?? '';
  let https = false;
  try {
    https = new URL(value).protocol === 'https:';
  } catch {
    // not absolute
  }
  if (!https) {
    throw new Error(`SUPABASE_URL must be an absolute https URL on a CI or Vercel build (e.g. https://<ref>.supabase.co); ${value ? 'the value set is not' : 'it is not set'}, and the site would ship without the chat`);
  }
}

/** `<SUPABASE_URL>/functions/v1` (no double slash), or undefined when SUPABASE_URL is unset or not a plain absolute http(s) URL (no credentials, query or fragment). */
export function functionsBaseUrl(supabaseUrl: string | undefined): string | undefined {
  const root = supabaseUrl?.trim().replace(/\/+$/, '');
  if (!root) return undefined;
  try {
    const url = new URL(root);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) return undefined;
  } catch {
    return undefined;
  }
  return `${root}/functions/v1`;
}
