import { describe, expect, it, vi } from 'vitest';
import { createSupabase } from './supabase';
import { fakeRunner } from './fakes';

const KEY = 'sb_secret_SERVICEKEY0123456789';
const TOKEN = 'sbp_ACCESSTOKEN0123456789';
const json = ['--output-format', 'json'];

describe('supabase', () => {
  it('lists projects from either a bare array or a wrapped one', async () => {
    for (const stdout of [
      '[{"id":"abc","name":"site","organization_id":"o1","region":"ap-southeast-2"}]',
      '{"projects":[{"ref":"abc","name":"site","organization_slug":"o1","region":"ap-southeast-2"}]}',
    ]) {
      const run = fakeRunner([{ tool: 'supabase', args: ['projects', 'list', ...json], stdout }]);
      expect(await createSupabase({ run }).listProjects()).toEqual([{ ref: 'abc', name: 'site', orgId: 'o1', region: 'ap-southeast-2' }]);
    }
  });

  // an empty name would never match the same-name check, so a second project could be created
  it.each(['[{"ref":"abc","title":"site"}]', '[{"slug":"abc","name":"site"}]'])('refuses a project list it cannot read (%s)', async (stdout) => {
    const run = fakeRunner([{ tool: 'supabase', args: ['projects', 'list', ...json], stdout }]);
    await expect(createSupabase({ run }).listProjects()).rejects.toThrow(/unexpected projects list/);
  });

  it('keeps the project status when the CLI reports one', async () => {
    const run = fakeRunner([{ tool: 'supabase', args: ['projects', 'list', ...json], stdout: '[{"ref":"abc","name":"site","organization_id":"o1","region":"r","status":"COMING_UP"}]' }]);
    expect((await createSupabase({ run }).listProjects())[0]?.status).toBe('COMING_UP');
  });

  it('creates a project and redacts the database password', async () => {
    const args = ['projects', 'create', 'site', '--org-id', 'o1', '--region', 'ap-southeast-2', '--db-password', 'pw-SECRET-1', '--yes', ...json];
    const run = fakeRunner([{ tool: 'supabase', args, stdout: '{"id":"abc","name":"site","organization_id":"o1"}' }]);
    expect(await createSupabase({ run }).createProject({ orgId: 'o1', name: 'site', region: 'ap-southeast-2', dbPassword: 'pw-SECRET-1' })).toMatchObject({ ref: 'abc' });
    expect(run.calls[0]?.opts?.secrets).toContain('pw-SECRET-1');
  });

  it('apiKeys fetches the secret key each call and derives the URL', async () => {
    const call = { tool: 'supabase' as const, args: ['projects', 'api-keys', '--remote=abc', '--reveal', ...json], stdout: JSON.stringify([{ name: 'anon', api_key: 'a', type: 'legacy' }, { name: 'service_role', api_key: 'legacy-key', type: 'legacy' }, { name: 'default', api_key: KEY, type: 'secret' }]) };
    const run = fakeRunner([call, call]);
    const supabase = createSupabase({ run });
    expect(await supabase.apiKeys('abc')).toEqual({ url: 'https://abc.supabase.co', serviceRoleKey: KEY });
    await supabase.apiKeys('abc');
    run.done();
  });

  it('apiKeys falls back to the legacy service_role key, and fails without printing any key', async () => {
    const args = ['projects', 'api-keys', '--remote=abc', '--reveal', ...json];
    const run = fakeRunner([
      { tool: 'supabase', args, stdout: '[{"name":"service_role","api_key":"legacy-key"}]' },
      { tool: 'supabase', args, stdout: `[{"name":"anon","api_key":"${KEY}"}]` },
    ]);
    const supabase = createSupabase({ run });
    expect((await supabase.apiKeys('abc')).serviceRoleKey).toBe('legacy-key');
    const error = await supabase.apiKeys('abc').catch((e: unknown) => e as Error);
    expect((error as Error).message).toMatch(/no service key/);
    expect((error as Error).message).not.toContain(KEY);
  });

  it('refuses a project ref that is not a plain id', async () => {
    const supabase = createSupabase({ run: fakeRunner([]) });
    await expect(supabase.apiKeys('abc.evil.com/x')).rejects.toThrow(/not a project ref/);
  });

  it('localStatus returns the loopback URL and key, or null when the stack is not running', async () => {
    const args = ['status', ...json];
    // the Docker CLI's replies: the variables (with others beside them), or exit 1 when its containers are gone
    const run = fakeRunner([
      { tool: 'supabase', args, stdout: `{"linked_project":null,"API_URL":"http://127.0.0.1:55321","SERVICE_ROLE_KEY":"${KEY}","message":""}` },
      { tool: 'supabase', args, stdout: '{"linked_project":null,"_tag":"Error","error":{"code":"StatusDbInspectError"}}', code: 1 },
    ]);
    const supabase = createSupabase({ run });
    expect(await supabase.localStatus()).toEqual({ url: 'http://127.0.0.1:55321', serviceRoleKey: KEY });
    expect(await supabase.localStatus()).toBeNull();
  });

  it('localStatus refuses a URL that is not loopback', async () => {
    const run = fakeRunner([{ tool: 'supabase', args: ['status', ...json], stdout: `{"API_URL":"https://abc.supabase.co","SERVICE_ROLE_KEY":"${KEY}"}` }]);
    await expect(createSupabase({ run }).localStatus()).rejects.toThrow(/not a loopback/);
  });

  it('setFunctionSecrets posts through the Management API, with no CLI call', async () => {
    const run = fakeRunner([]);
    const fetch = vi.fn(async () => new Response(null, { status: 201 }));
    await createSupabase({ run, fetch, accessToken: TOKEN }).setFunctionSecrets('abc', { IP_HASH_SALT: 'salt-value' });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.supabase.com/v1/projects/abc/secrets');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(init.body as string)).toEqual([{ name: 'IP_HASH_SALT', value: 'salt-value' }]);
    run.done();
  });

  it('a refused Management API call redacts the token and the values', async () => {
    const fetch = vi.fn(async () => new Response(`bad ${TOKEN} salt-value`, { status: 400 }));
    const error = await createSupabase({ run: fakeRunner([]), fetch, accessToken: TOKEN })
      .setFunctionSecrets('abc', { IP_HASH_SALT: 'salt-value' })
      .catch((e: unknown) => e as Error);
    expect((error as Error).message).toContain('HTTP 400');
    expect((error as Error).message).not.toContain(TOKEN);
    expect((error as Error).message).not.toContain('salt-value');
  });

  it('redacts before it cuts a long error body, so no part of a value survives', async () => {
    const value = 'sk-FAKEPROVIDERKEY-0123456789';
    const fetch = vi.fn(async () => new Response(`${'x'.repeat(485)}${value}`, { status: 400 }));
    const error = await createSupabase({ run: fakeRunner([]), fetch, accessToken: TOKEN }).setFunctionSecrets('abc', { K: value }).catch((e: unknown) => e as Error);
    expect((error as Error).message).not.toContain('sk-FAKE');
  });

  it('a value echoed JSON-escaped is redacted', async () => {
    const value = 'pa"ss\\word-FAKE';
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => new Response(String(init?.body), { status: 400 }));
    const error = await createSupabase({ run: fakeRunner([]), fetch: fetch as typeof globalThis.fetch, accessToken: TOKEN }).setFunctionSecrets('abc', { K: value }).catch((e: unknown) => e as Error);
    expect((error as Error).message).not.toContain('word-FAKE');
  });

  it('a token that breaks the request header never appears in the error', async () => {
    const bad = 'sbp_FIRSTLINE\nsbp_SECONDLINE';
    const error = await createSupabase({ run: fakeRunner([]), accessToken: bad }).poolerHost('abc').catch((e: unknown) => e as Error);
    expect((error as Error).message).toMatch(/access token/);
    expect((error as Error).message).not.toMatch(/FIRSTLINE|SECONDLINE/);
    expect((error as Error).cause).toBeUndefined();
  });

  it('a network failure is redacted and carries no cause', async () => {
    const fetch = vi.fn(async () => {
      throw new Error(`connect failed with ${TOKEN}`);
    });
    const error = await createSupabase({ run: fakeRunner([]), fetch, accessToken: TOKEN }).poolerHost('abc').catch((e: unknown) => e as Error);
    expect((error as Error).message).toContain('connect failed with ***');
    expect((error as Error).cause).toBeUndefined();
  });

  it('login hands the terminal to the CLI (it needs a TTY and prints a link)', async () => {
    const run = fakeRunner([{ tool: 'supabase', args: ['login'] }]);
    await createSupabase({ run }).login();
    expect(run.calls[0]?.opts?.interactive).toBe(true);
  });

  it('without an access token the Management API calls say what is missing', async () => {
    await expect(createSupabase({ run: fakeRunner([]) }).poolerHost('abc')).rejects.toThrow(/Supabase access token/);
  });

  it('poolerHost reads the primary pooler host', async () => {
    const body = [{ database_type: 'READ_REPLICA', db_host: 'aws-1-x.pooler.supabase.com' }, { database_type: 'PRIMARY', db_host: 'aws-0-ap-southeast-2.pooler.supabase.com' }];
    const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
    expect(await createSupabase({ run: fakeRunner([]), fetch, accessToken: TOKEN }).poolerHost('abc')).toBe('aws-0-ap-southeast-2.pooler.supabase.com');
    expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe('https://api.supabase.com/v1/projects/abc/config/database/pooler');
  });

  it('lists function secret names only', async () => {
    const run = fakeRunner([{ tool: 'supabase', args: ['secrets', 'list', '--remote=abc', ...json], stdout: '[{"name":"ALLOWED_ORIGINS","value":"digest"}]' }]);
    expect(await createSupabase({ run }).listFunctionSecretNames('abc')).toEqual(['ALLOWED_ORIGINS']);
  });

  // the reply of `api-keys --reveal` holds the keys, and a failed run can still have printed them
  it.each([
    ['stdout', { stdout: `[{"api_key":"${KEY}"}]` }],
    ['stderr', { stderr: `debug: ${KEY}` }],
  ])('a failed api-keys call shows nothing the CLI printed (%s)', async (_where, output) => {
    const run = fakeRunner([{ tool: 'supabase', args: ['projects', 'api-keys', '--remote=abc', '--reveal', ...json], code: 1, ...output }]);
    const error = await createSupabase({ run }).apiKeys('abc').catch((e: unknown) => e as Error);
    expect((error as Error).message).toMatch(/api-keys failed \(exit 1\)/);
    expect((error as Error).message).not.toContain('SERVICEKEY');
  });

  // JSON.parse quotes its input in the error it throws
  it('a reply that is not JSON is never quoted', async () => {
    const fetch = vi.fn(async () => new Response('SENTINELBODY not json', { status: 200 }));
    const error = await createSupabase({ run: fakeRunner([]), fetch, accessToken: TOKEN }).setFunctionSecrets('abc', { K: 'v-123456' }).catch((e: unknown) => e as Error);
    expect((error as Error).message).toMatch(/did not return JSON/);
    expect((error as Error).message).not.toContain('SENTINEL');
    expect((error as Error).cause).toBeUndefined();
  });

  // an API that echoes the request cut short would slip past a redaction of whole values
  it('a refused call that carried secrets shows no part of the reply', async () => {
    const fetch = vi.fn(async () => new Response('invalid value "sk-FAKEPROV', { status: 422 }));
    const error = await createSupabase({ run: fakeRunner([]), fetch, accessToken: TOKEN }).setFunctionSecrets('abc', { K: 'sk-FAKEPROVIDERKEY' }).catch((e: unknown) => e as Error);
    expect((error as Error).message).toContain('HTTP 422');
    expect((error as Error).message).not.toContain('sk-FAKE');
  });

  it('a refused read still says what the API replied', async () => {
    const fetch = vi.fn(async () => new Response('{"message":"JWT could not be decoded"}', { status: 401 }));
    await expect(createSupabase({ run: fakeRunner([]), fetch, accessToken: TOKEN }).poolerHost('abc')).rejects.toThrow(/HTTP 401.*JWT could not be decoded/);
  });

  // read as "not set", a name would have --yes replace the provider key and make a new salt
  it.each(['[{"NAME":"ANTHROPIC_API_KEY"}]', '[{"name":"A"},{"name":""}]', '["ANTHROPIC_API_KEY"]', '[null]'])('refuses a function secret list it cannot read (%s)', async (stdout) => {
    const run = fakeRunner([{ tool: 'supabase', args: ['secrets', 'list', '--remote=abc', ...json], stdout }]);
    await expect(createSupabase({ run }).listFunctionSecretNames('abc')).rejects.toThrow(/unexpected secrets list/);
  });

  // a logged-out CLI that waits for a login of its own must not hang the wizard
  it('the login check gives up after 30 s', async () => {
    const run = fakeRunner([{ tool: 'supabase', args: ['projects', 'list', '--output-format', 'json'] }]);
    await createSupabase({ run }).loggedIn();
    expect(run.calls[0]?.opts?.timeoutMs).toBe(30_000);
  });
});

describe('supabase: starting the local stack', () => {
  const args = ['start', '-x', 'studio,realtime', '--workdir', '/clone'];

  it('runs start with the given exclusions in that clone', async () => {
    const run = fakeRunner([{ tool: 'supabase', args, stdout: 'API URL: http://127.0.0.1:55321' }]);
    await createSupabase({ run }).startLocal(['start', '-x', 'studio,realtime'], '/clone');
    run.done();
  });

  // stdout of `supabase start` prints the local keys, and an error can quote one
  it('a failure shows the end of stderr with every key hidden, and none of stdout', async () => {
    const jwt = 'eyJhbGciOi.eyJpc3MiOi.c2lnbmF0dXJl';
    const run = fakeRunner([{ tool: 'supabase', args, stdout: 'secret: sb_secret_STDOUTKEY', stderr: `port is taken ${jwt} sb_secret_SENTINELkey postgresql://postgres:SENTINELpw@127.0.0.1:55322/postgres`, code: 1 }]);
    const error = await createSupabase({ run }).startLocal(['start', '-x', 'studio,realtime'], '/clone').catch((e: unknown) => e as Error);
    expect((error as Error).message).toMatch(/supabase start failed \(exit 1\).*port is taken/s);
    expect((error as Error).message).not.toMatch(/SENTINEL|STDOUTKEY|eyJ/);
  });
});

// an exported SUPABASE_PROJECT_ID or SUPABASE_API_PORT would aim a local command at another stack than config.toml names
describe('supabase: local calls', () => {
  const exported = ['SUPABASE_PROJECT_ID', 'SUPABASE_API_PORT', 'SUPABASE_ACCESS_TOKEN'];
  const withEnv = async (call: (supabase: ReturnType<typeof createSupabase>) => Promise<unknown>, args: string[]) => {
    for (const name of exported) vi.stubEnv(name, 'exported');
    try {
      const run = fakeRunner([{ tool: 'supabase', args, code: args[0] === 'status' ? 1 : 0 }]);
      await call(createSupabase({ run }));
      return run.calls[0]?.opts?.env ?? {};
    } finally {
      vi.unstubAllEnvs();
    }
  };

  it.each([
    ['status', (supabase: ReturnType<typeof createSupabase>) => supabase.localStatus(), ['status', ...json]],
    ['start', (supabase: ReturnType<typeof createSupabase>) => supabase.startLocal(['start'], '/clone'), ['start', '--workdir', '/clone']],
  ] as const)('%s gets none of the exported SUPABASE_ variables', async (_name, call, args) => {
    const env = await withEnv(call, [...args]);
    for (const name of exported) expect(Object.keys(env)).toContain(name);
    for (const name of exported) expect(env[name]).toBeUndefined();
  });
});
