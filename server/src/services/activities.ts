import { db, insertId } from '../db/knex.js';
import { HttpError } from '../errors.js';
import { jobAccess, JobAccess } from '../access.js';
import type { PortalUser } from '../types.js';

export const STATUSES = ['open', 'draft', 'sent', 'awaiting_client', 'received', 'in_review', 'returned', 'approved', 'completed', 'cancelled'] as const;
export const DONE = ['completed', 'cancelled', 'approved'];

/** All job numbers an activity belongs to (its own job, and for "customer" scope every linked job). */
export async function activityJobs(a: any): Promise<string[]> {
  const extra = (await db('activity_jobs').where({ activity_id: a.id }).select('job_no')).map((r: any) => r.job_no);
  return [...new Set([a.job_no, ...extra])];
}

/**
 * An activity the user may open: through any of its jobs. Clients never see RCP-only activities (they get 404, not
 * 403, so the activity's existence is not revealed).
 */
export async function activityAccess(user: PortalUser | undefined, id: number, viaJob?: string): Promise<{ activity: any; access: JobAccess }> {
  const a = await db('activities').where({ id }).first();
  if (!a) throw new HttpError(404, 'Activity not found');
  const jobs = await activityJobs(a);
  const order = viaJob && jobs.includes(viaJob) ? [viaJob, ...jobs.filter((j) => j !== viaJob)] : jobs;
  let last: any = null;
  for (const j of order) {
    try {
      const access = await jobAccess(user, j);
      if (access.mode === 'client' && (a.rcp_only || a.status === 'draft')) throw new HttpError(404, 'Activity not found');
      return { activity: a, access };
    } catch (e) { last = e; }
  }
  throw last ?? new HttpError(403, 'No access');
}

export async function createActivity(user: PortalUser, p: { jobNo: string; taskNo?: string | null; type: string; title: string; body?: string | null; rcpOnly?: boolean; dueDate?: string | null; status?: string; scope?: 'job' | 'task' | 'customer'; jobNos?: string[]; workflowVersionId?: number | null }) {
  const job = await db('nav_jobs').where({ job_no: p.jobNo }).first();
  if (!job) throw new HttpError(404, 'Job not found');
  if (p.taskNo && !(await db('nav_job_tasks').where({ job_no: p.jobNo, task_no: p.taskNo }).first())) throw new HttpError(400, 'Unknown job task');
  const scope = p.scope ?? (p.taskNo ? 'task' : 'job');
  const id = await insertId('activities', {
    job_no: p.jobNo, task_no: p.taskNo || null, scope, corporation_no: job.corporation_no, type: p.type, title: p.title.slice(0, 300), body: p.body ?? null,
    status: p.status ?? 'open', rcp_only: !!p.rcpOnly, due_date: p.dueDate || null, workflow_version_id: p.workflowVersionId ?? null,
    created_by: user.id, created_at: new Date(), updated_at: new Date(),
  });
  if (scope === 'customer') {
    // general to several jobs of the same parent customer (requirement 4): only jobs of that corporation the user is on
    for (const j of [...new Set(p.jobNos || [])].filter((x) => x !== p.jobNo)) {
      const other = await db('nav_jobs').where({ job_no: j }).first();
      if (!other || other.corporation_no !== job.corporation_no) throw new HttpError(400, `Job ${j} is not a job of the same customer`);
      await jobAccess(user, j);
      await db('activity_jobs').insert({ activity_id: id, job_no: j });
    }
  }
  return id;
}

/** Activities visible on a job: its own and customer-wide ones linked to it. */
export async function jobActivities(jobNo: string, clientView: boolean) {
  const linked = db('activity_jobs').where({ job_no: jobNo }).select('activity_id');
  const q = db('activities as a').leftJoin('users as u', 'u.id', 'a.created_by')
    .where((w) => w.where('a.job_no', jobNo).orWhereIn('a.id', linked))
    .select('a.*', 'u.display_name as created_by_name').orderBy('a.created_at', 'desc');
  if (clientView) q.where('a.rcp_only', false).whereNot('a.status', 'draft'); // drafts (e.g. unsent worksheets) are RCP's until sent
  return q;
}
