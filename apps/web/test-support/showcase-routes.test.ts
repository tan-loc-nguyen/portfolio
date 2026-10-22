import { afterEach, describe, expect, it, vi } from 'vitest';

// Task 7.3: /__ui is a test route. It exists only when UI_SHOWCASE=1 (dev, and the dedicated e2e build).
async function load<T>(path: string, env: string | undefined): Promise<T> {
  vi.resetModules();
  if (env === undefined) vi.stubEnv('UI_SHOWCASE', '');
  else vi.stubEnv('UI_SHOWCASE', env);
  return (await import(path)).default as T;
}

afterEach(() => vi.unstubAllEnvs());

type Route = { path?: string; file: string; index?: boolean };
type Config = { prerender?: string[]; buildDirectory?: string; ssr?: boolean };

describe('routes.ts', () => {
  it('has only the home route in a normal build', async () => {
    const routes = await load<Route[]>('../app/routes.ts', undefined);
    expect(routes.map((r) => r.file)).toEqual(['routes/home.tsx']);
    expect(JSON.stringify(routes)).not.toContain('__ui');
  });

  it('adds /__ui only when UI_SHOWCASE=1', async () => {
    const routes = await load<Route[]>('../app/routes.ts', '1');
    expect(routes.map((r) => r.path)).toEqual([undefined, '__ui']);
    expect(routes[1]!.file).toBe('routes/ui-showcase.tsx');
  });

  it.each(['0', 'true', 'yes'])('ignores UI_SHOWCASE=%s (only "1" turns it on)', async (v) => {
    expect((await load<Route[]>('../app/routes.ts', v)).length).toBe(1);
  });
});

describe('react-router.config.ts', () => {
  it('prerenders only / into build/ in a normal build', async () => {
    const config = await load<Config>('../react-router.config.ts', undefined);
    expect(config).toMatchObject({ ssr: false, prerender: ['/'] });
    expect(config.buildDirectory ?? 'build').toBe('build');
  });

  it('showcase build prerenders /__ui too and writes to build-showcase/, never over the production build', async () => {
    const config = await load<Config>('../react-router.config.ts', '1');
    expect(config.prerender).toEqual(['/', '/__ui']);
    expect(config.buildDirectory).toBe('build-showcase');
  });
});
