import { db, insertId } from '../db/knex.js';
import { config } from '../config.js';
import { nav } from './navision.js';
import { getSetting } from '../settings.js';

/**
 * Refreshes the read-only Navision cache (jobs, tasks, team) – delete and reload in one transaction, like RCPTime2026's
 * runNavisionSync. A failed pull keeps the previous cache. Runs every NAV_SYNC_HOURS and from Admin › Navision.
 */
let running: Promise<unknown> | null = null;

export function syncNavision(userId?: number) {
  if (!running) running = doSync(userId).finally(() => { running = null; });
  return running as Promise<{ jobs: number; tasks: number; team: number }>;
}

async function doSync(userId?: number) {
  const runId = await insertId('nav_sync_runs', { started_at: new Date(), status: 'running', started_by: userId ?? null });
  const log: string[] = [];
  try {
    const [jobs, tasks, team] = await Promise.all([nav.jobs(), nav.tasks(), nav.team()]);
    log.push(`Received ${jobs.length} jobs, ${tasks.length} job tasks, ${team.length} team rows`);
    const taskField = await getSetting('taskTypeField');
    const at = new Date();
    await db.transaction(async (t) => {
      await t('nav_job_team').delete();
      await t('nav_job_tasks').delete();
      await t('nav_jobs').delete();
      for (const part of chunks(jobs, 100)) await t('nav_jobs').insert(part.map((j) => ({
        job_no: j.jobNo, description: j.description.slice(0, 250), status: j.status, is_active: j.isActive, customer_no: j.customerNo, customer_name: j.customerName.slice(0, 250),
        corporation_no: j.corporationNo || j.customerNo, corporation_name: (j.corporationName || j.customerName).slice(0, 250), opportunity_no: j.opportunityNo, job_folder: j.jobFolder.slice(0, 400), synced_at: at,
      })));
      const seen = new Set<string>();
      const taskRows = tasks.filter((x) => { const k = `${x.jobNo}|${x.taskNo}`; if (seen.has(k)) return false; seen.add(k); return true; }).map((x) => ({
        job_no: x.jobNo, task_no: x.taskNo, description: x.description.slice(0, 250),
        task_type: String((taskField !== 'TaskType' && (x.raw as any)?.[taskField]) || x.taskType || '').slice(0, 60), is_active: x.isActive,
      }));
      for (const part of chunks(taskRows, 100)) await t('nav_job_tasks').insert(part);
      const seenT = new Set<string>();
      const teamRows = team.filter((x) => { const k = `${x.jobNo}|${x.resourceNo}|${x.role}`; if (seenT.has(k)) return false; seenT.add(k); return true; })
        .map((x) => ({ job_no: x.jobNo, resource_no: x.resourceNo, role: x.role, resource_name: x.name.slice(0, 120), email: x.email || null }));
      for (const part of chunks(teamRows, 100)) await t('nav_job_team').insert(part);
    });
    await db('nav_sync_runs').where({ id: runId }).update({ finished_at: new Date(), status: 'succeeded', log: log.join('\n') });
    return { jobs: jobs.length, tasks: tasks.length, team: team.length };
  } catch (e: any) {
    log.push(`Failed: ${e?.message || e}`);
    await db('nav_sync_runs').where({ id: runId }).update({ finished_at: new Date(), status: 'failed', log: log.join('\n') });
    throw e;
  }
}

function chunks<T>(a: T[], n: number): T[][] { const out: T[][] = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; }

export async function lastSync() { return db('nav_sync_runs').orderBy('id', 'desc').first(); }

export async function syncIfStale() {
  const last = await db('nav_sync_runs').where({ status: 'succeeded' }).orderBy('id', 'desc').first();
  if (!last || Date.now() - new Date(last.finished_at).getTime() > config.nav.syncHours * 3600_000) await syncNavision();
}

/** Job contacts are read from Navision when needed (never stored), with a short cache. */
const contactCache = new Map<string, { at: number; v: Awaited<ReturnType<typeof nav.jobContacts>> }>();
export async function jobContacts(jobNo: string, fresh = false) {
  const c = contactCache.get(jobNo);
  if (!fresh && c && Date.now() - c.at < 5 * 60_000) return c.v;
  const v = await nav.jobContacts(jobNo);
  contactCache.set(jobNo, { at: Date.now(), v });
  return v;
}
export const clearContactCache = () => contactCache.clear();
