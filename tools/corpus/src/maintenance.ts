import { LIMITS } from '@portfolio/shared';

type MaintenanceResult = { activeVersion: string | null; purged: number; staleSettled: number; purgedQuestions: number };

/**
 * The daily cron: purges chat history and saved questions older than their retention days, settles reservations left open by
 * crashed requests, and reports the active corpus version. It is also the traffic that keeps a Free-plan project from pausing.
 * Error messages never contain the key.
 */
export async function runMaintenance(url: string, serviceRoleKey: string, deps: { fetch?: typeof fetch } = {}): Promise<MaintenanceResult> {
  const doFetch = deps.fetch ?? fetch;
  const rpc = async (name: string, args: Record<string, number>): Promise<unknown> => {
    let response: Response;
    try {
      response = await doFetch(`${url.replace(/\/+$/, '')}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: { apikey: serviceRoleKey, authorization: `Bearer ${serviceRoleKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(args),
      });
    } catch {
      throw new Error('could not reach the database API (is the Supabase project paused or the URL wrong?)');
    }
    if (!response.ok) throw new Error(`${name} failed: HTTP ${response.status}`);
    return response.json().catch(() => null);
  };
  const body = (await rpc('daily_maintenance', { p_retention_days: LIMITS.retentionDays, p_stale_minutes: LIMITS.staleReservationMinutes })) as { active_version?: unknown; purged?: unknown; stale_settled?: unknown } | null;
  if (body === null || typeof body !== 'object' || typeof body.purged !== 'number' || typeof body.stale_settled !== 'number' || !('active_version' in body)) {
    throw new Error('daily_maintenance returned an unexpected reply');
  }
  const purgedQuestions = await rpc('purge_old_questions', { p_retention_days: LIMITS.questionRetentionDays });
  if (typeof purgedQuestions !== 'number') throw new Error('purge_old_questions returned an unexpected reply');
  return { activeVersion: typeof body.active_version === 'string' ? body.active_version : null, purged: body.purged, staleSettled: body.stale_settled, purgedQuestions };
}

/** What the cron should shout about: errors fail the run, warnings only annotate it. */
export function assessMaintenance(r: Omit<MaintenanceResult, 'purgedQuestions'>): { errors: string[]; warnings: string[] } {
  const errors = r.activeVersion === null ? ['there is no active corpus version: the chat answers "not ready" until one is released'] : [];
  const warnings = r.staleSettled > 0 ? [`${r.staleSettled} stale reservation(s) had to be settled: chat requests are crashing before they finish`] : [];
  return { errors, warnings };
}
