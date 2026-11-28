import { describe, expect, it, vi } from 'vitest';
import { LIMITS } from '@portfolio/shared';
import { assessMaintenance, runMaintenance } from './maintenance';

const URL_ = 'https://abc.supabase.co';
const KEY = 'sb_secret_test_value_123';
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const result = { active_version: '9ad2ee22-4fea-4fed-a084-c5a44d255dd7', purged: 3, stale_settled: 0 };
/** daily_maintenance answers first, then purge_old_questions with how many it deleted. */
const replies = () => vi.fn(async (url: unknown) => ok(String(url).endsWith('/purge_old_questions') ? 4 : result));

describe('runMaintenance (the daily cron)', () => {
  it('calls daily_maintenance with the retention limits and the service key', async () => {
    const fetch = replies();
    const out = await runMaintenance(URL_, KEY, { fetch });
    expect(out).toEqual({ activeVersion: result.active_version, purged: 3, staleSettled: 0, purgedQuestions: 4 });
    const second = fetch.mock.calls[1] as unknown as [string, RequestInit];
    expect(second[0]).toBe('https://abc.supabase.co/rest/v1/rpc/purge_old_questions');
    expect(JSON.parse(second[1].body as string)).toEqual({ p_retention_days: LIMITS.questionRetentionDays });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://abc.supabase.co/rest/v1/rpc/daily_maintenance');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ p_retention_days: LIMITS.retentionDays, p_stale_minutes: LIMITS.staleReservationMinutes });
    const headers = init.headers as Record<string, string>;
    expect(headers['apikey']).toBe(KEY);
    expect(headers['authorization']).toBe(`Bearer ${KEY}`);
  });

  it('fails the run when the old questions cannot be deleted, so the promise of deleting them is not broken quietly', async () => {
    const fetch = vi.fn(async (url: unknown) => (String(url).endsWith('/purge_old_questions') ? new Response('no', { status: 404 }) : ok(result)));
    await expect(runMaintenance(URL_, KEY, { fetch })).rejects.toThrow(/purge_old_questions failed: HTTP 404/);
  });

  it('accepts a trailing slash in the URL', async () => {
    const fetch = replies();
    await runMaintenance(`${URL_}/`, KEY, { fetch });
    expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe('https://abc.supabase.co/rest/v1/rpc/daily_maintenance');
  });

  it('an HTTP error names the status and never the key', async () => {
    const fetch = vi.fn(async () => new Response(`bad ${KEY}`, { status: 401 }));
    const error = await runMaintenance(URL_, KEY, { fetch }).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/401/);
    expect((error as Error).message).not.toContain(KEY);
  });

  it('an unreachable or paused project fails loudly without the key', async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError(`fetch failed for ${KEY}`);
    });
    const error = await runMaintenance(URL_, KEY, { fetch }).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/could not reach.*paused/s);
    expect((error as Error).message).not.toContain(KEY);
  });

  it('a malformed reply is an error', async () => {
    await expect(runMaintenance(URL_, KEY, { fetch: async () => ok({ nope: true }) })).rejects.toThrow(/unexpected reply/);
  });
});

describe('assessMaintenance', () => {
  it('a healthy run has no warnings and no errors', () => {
    expect(assessMaintenance({ activeVersion: 'v', purged: 0, staleSettled: 0 })).toEqual({ errors: [], warnings: [] });
  });

  it('stale reservations that had to be settled warn that requests are crashing', () => {
    const a = assessMaintenance({ activeVersion: 'v', purged: 0, staleSettled: 2 });
    expect(a.errors).toEqual([]);
    expect(a.warnings.join(' ')).toMatch(/2 stale.*crashing/);
  });

  it('no active corpus version is an error (the chat would answer not_ready)', () => {
    const a = assessMaintenance({ activeVersion: null, purged: 0, staleSettled: 0 });
    expect(a.errors.join(' ')).toMatch(/no active corpus version/);
  });
});
