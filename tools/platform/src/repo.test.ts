// What the repo's own config must keep so a forker can run it: a Docker local database on its own ports, and Windows-safe scripts.
import { existsSync, globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { workspaceRoot } from './run';

const ROOT = workspaceRoot();
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const scriptsOf = (path: string) => (JSON.parse(read(path)) as { scripts?: Record<string, string> }).scripts ?? {};

/** The `key = value` lines of one TOML table. */
function table(toml: string, name: string): Record<string, string> {
  const body = toml.split(/^\[/m).find((part) => part.startsWith(`${name}]`)) ?? '';
  return Object.fromEntries([...body.matchAll(/^(\w+) *= *(.+?) *$/gm)].map((m) => [m[1] as string, m[2] as string]));
}

describe('the local database is Docker', () => {
  const config = read('supabase/config.toml');

  it('does not turn on the experimental stack backend, and db:start picks no runtime', () => {
    expect(config).not.toMatch(/^stack *=/m);
    expect(scriptsOf('package.json')['db:start']).toMatch(/^supabase start -x [a-z,-]+$/);
  });

  // on the default ports, another project's stack on 127.0.0.1 answers instead of ours, and db reset or migrations then hit its database
  it.each([
    ['api', 'port', 54321],
    ['db', 'port', 54322],
    ['db', 'shadow_port', 54320],
    ['db.pooler', 'port', 54329],
    ['studio', 'port', 54323],
    ['local_smtp', 'port', 54324],
    ['analytics', 'port', 54327],
    ['edge_runtime', 'inspector_port', 8083],
  ] as const)('[%s] %s is set, and is not the CLI default %i', (section, key, cliDefault) => {
    const port = Number(table(config, section)[key]);
    expect(Number.isInteger(port)).toBe(true);
    expect(port).not.toBe(cliDefault);
  });

  // every uncommented `port` or `*_port` line
  const ports = [...config.matchAll(/^(?:\w+_)?port *= *(\d+)/gm)].map((m) => Number(m[1]));

  // one key on another key's default collides just the same
  it('uses no port of the CLI default range 54320-54329, under any key', () => {
    expect(ports.length).toBeGreaterThanOrEqual(8);
    expect(ports.filter((port) => port >= 54320 && port <= 54329)).toEqual([]);
  });

  it('gives every service its own port', () => {
    expect(new Set(ports).size).toBe(ports.length);
  });
});

describe('package scripts run on Windows', () => {
  const manifests = ['package.json', ...globSync(['apps/*/package.json', 'packages/*/package.json', 'tools/*/package.json', 'evals/package.json'], { cwd: ROOT })].filter((path) =>
    existsSync(join(ROOT, path)),
  );
  // contributor-only, documented as macOS, Linux or WSL
  const POSIX_ONLY = new Set(['db:test:concurrency']);
  const scripts = manifests.flatMap((path) => Object.entries(scriptsOf(path)).filter(([name]) => !POSIX_ONLY.has(name)).map(([name, script]) => [path, name, script] as const));

  it('reads every workspace manifest', () => {
    expect(manifests.length).toBeGreaterThan(6);
  });

  it.each(scripts)('%s %s has no POSIX-only syntax', (_path, _name, script) => {
    expect(script).not.toMatch(/(^|&&|\|\||;)\s*[A-Za-z_][A-Za-z0-9_]*=/); // inline VAR=x
    expect(script).not.toMatch(/\$|'|`/); // variables, single quotes, backticks
    expect(script).not.toMatch(/(^|&&|\|\||;)\s*(bash|sh|rm|cp|mv|export)\s/);
  });
});

describe('checkouts', () => {
  // Git for Windows converts to CRLF by default; the sprite, fixtures and content are compared byte for byte
  it('keeps LF line endings on every OS', () => {
    expect(read('.gitattributes')).toMatch(/^\* text=auto eol=lf$/m);
  });
});
