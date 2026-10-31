// Public build-time function URLs (D12, D28); unset base = no chat.
const REGION = /^[a-z0-9-]+$/;

/** `<base>/<name>[?forceFunctionRegion=]`; undefined without a base, throws on a bad region. */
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

/** Lazy so tests can stub the env. */
export const chatEndpoint = (): string | undefined => functionUrl('chat', import.meta.env.VITE_FUNCTIONS_URL, import.meta.env.VITE_FUNCTIONS_REGION);

export const chatEnabled = (endpoint: string | undefined = chatEndpoint()): boolean => Boolean(endpoint);
