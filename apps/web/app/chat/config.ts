// Public build-time function URL (D12, D28); an empty base = no chat.

/** `<base>/<name>`; undefined without a base. */
export function functionUrl(name: string, base: string | undefined): string | undefined {
  const root = base?.trim().replace(/\/+$/, '');
  if (!root) return undefined;
  return `${root}/${name.replace(/^\/+/, '')}`;
}

/** Lazy so tests can stub the constant. */
export const chatEndpoint = (): string | undefined => functionUrl('chat', __FUNCTIONS_URL__);

export const chatEnabled = (endpoint: string | undefined = chatEndpoint()): boolean => Boolean(endpoint);
