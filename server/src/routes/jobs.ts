import { Router } from 'express';
import { db, json } from '../db/knex.js';
import { config } from '../config.js';
import { ah, HttpError } from '../errors.js';
import { clientJobs, jobAccess, rcpJobNos, requireRcpMode } from '../access.js';
import { jobContacts } from '../nav/sync.js';
import { logAction } from '../log.js';
import { getBool } from '../settings.js';
import { activityAccess, createActivity, jobActivities, DONE } from '../services/activities.js';
import { ACTIVITY_TYPES } from '../workflows/definition.js';

export const jobsRouter = Router();

const jobOut = (j: any) => ({ jobNo: j.job_no, description: j.description, status: j.status, isActive: !!j.is_active, customerNo: j.customer_no, customerName: j.customer_name, corporationNo: j.corporation_no, corporationName: j.corporation_name, opportunityNo: j.opportunity_no, syncedAt: j.synced_at });

/** The signed-in user, the mode and what the page header needs. */
jobsRouter.get('/me', ah(async (req, res) => {
  const u = req.user!;
  const unread = await db('notifications').where({ user_id: u.id }).whereNull('read_at').count({ c: 'id' }).first();
  res.json({ user: u, environment: config.environment, build: config.build, authMode: config.authMode, unreadNotifications: Number(unread?.c || 0) });
}));

/** Jobs list: RCP mode – the user's team jobs; client mode – jobs where the user is a contact with access. */
jobsRouter.get('/jobs', ah(async (req, res) => {
  const u = req.user!;
  const q = db('nav_jobs').orderBy('job_no', 'desc');
  if (u.mode === 'rcp') {
    const nos = await rcpJobNos(u);
    if (nos !== 'all') q.whereIn('job_no', nos.length ? nos : ['']);
    if (req.query.all !== '1') q.where('is_active', true);
    if (req.query.q) { const s = `%${String(req.query.q)}%`; q.where((w) => w.where('job_no', 'like', s).orWhere('description', 'like', s).orWhere('customer_name', 'like', s)); }
    const jobs = await q.limit(1000);
    const roles = u.resourceNo ? await db('nav_job_team').where({ resource_no: u.resourceNo }).whereIn('job_no', jobs.map((j: any) => j.job_no)) : [];
    const open = await db('activities').whereNotIn('status', DONE).whereIn('job_no', jobs.map((j: any) => j.job_no)).groupBy('job_no').select('job_no').count({ c: 'id' });
    const staged = await db('staged_uploads').where({ status: 'pending' }).whereIn('job_no', jobs.map((j: any) => j.job_no)).groupBy('job_no').select('job_no').count({ c: 'id' });
    res.json(jobs.map((j: any) => ({ ...jobOut(j), roles: roles.filter((r: any) => r.job_no === j.job_no).map((r: any) => r.role), openActivities: Number(open.find((o: any) => o.job_no === j.job_no)?.c || 0), pendingUploads: Number(staged.find((o: any) => o.job_no === j.job_no)?.c || 0) })));
  } else {
    const mine = await clientJobs(u.email);
    const jobs = mine.length ? await q.whereIn('job_no', mine.map((m) => m.jobNo)) : [];
    const open = await db('activities').where({ rcp_only: false }).whereIn('status', ['awaiting_client', 'sent', 'returned']).whereIn('job_no', jobs.map((j: any) => j.job_no)).groupBy('job_no').select('job_no').count({ c: 'id' });
    res.json(jobs.map((j: any) => ({ ...jobOut(j), roles: ['client'], waitingForYou: Number(open.find((o: any) => o.job_no === j.job_no)?.c || 0) })));
  }
}));

jobsRouter.get('/jobs/:jobNo', ah(async (req, res) => {
  const access = await jobAccess(req.user, String(req.params.jobNo));
  if (access.viaAdmin) await logAction(req.user, { action: 'job.adminView', jobNo: access.jobNo });
  const j = await db('nav_jobs').where({ job_no: access.jobNo }).first();
  const tasks = await db('nav_job_tasks').where({ job_no: access.jobNo }).orderBy('task_no');
  const ops = (await db('job_operator_ids').where({ job_no: access.jobNo }).orderBy('phmsa_operator_id')).map((r: any) => r.phmsa_operator_id);
  const out: any = { ...jobOut(j), access: { mode: access.mode, roles: access.roles }, tasks: tasks.map((t: any) => ({ taskNo: t.task_no, description: t.description, taskType: t.task_type, isActive: !!t.is_active })), phmsaOperatorIds: ops };
  if (access.mode === 'rcp') {
    out.jobFolder = j.job_folder;
    out.team = (await db('nav_job_team').where({ job_no: access.jobNo })).map((t: any) => ({ resourceNo: t.resource_no, role: t.role, name: t.resource_name, email: t.email }));
    // other jobs of the same parent customer the user can open (for customer-wide activities)
    const nos = await rcpJobNos(req.user!);
    const q = db('nav_jobs').where({ corporation_no: j.corporation_no }).whereNot({ job_no: j.job_no }).orderBy('job_no', 'desc');
    if (nos !== 'all') q.whereIn('job_no', nos.length ? nos : ['']);
    out.relatedJobs = (await q.limit(200)).map(jobOut);
  }
  res.json(out);
}));

// ------------------------------------------------------------------ job contacts and their portal access (req. 9)
jobsRouter.get('/jobs/:jobNo/contacts', ah(async (req, res) => {
  const access = await jobAccess(req.user, String(req.params.jobNo));
  requireRcpMode(access);
  const contacts = await jobContacts(access.jobNo, req.query.fresh === '1');
  const rows = await db('job_contact_access').where({ job_no: access.jobNo });
  const def = await getBool('contactAccessDefault');
  const lastSeen = await db('users').whereIn('email', contacts.map((c) => c.email).filter(Boolean)).select('email', 'last_login_at');
  res.json(contacts.map((c) => {
    const r = rows.find((x: any) => x.contact_no === c.contactNo);
    return { ...c, portalAccess: r ? !!r.enabled : def, explicit: !!r, lastSignIn: lastSeen.find((u: any) => u.email === c.email)?.last_login_at ?? null };
  }));
}));
jobsRouter.put('/jobs/:jobNo/contacts/:contactNo', ah(async (req, res) => {
  const access = await jobAccess(req.user, String(req.params.jobNo));
  requireRcpMode(access);
  const c = (await jobContacts(access.jobNo, true)).find((x) => x.contactNo === req.params.contactNo);
  if (!c) throw new HttpError(404, 'Contact is not on this job in Navision');
  if (!c.email) throw new HttpError(400, 'The contact has no e-mail address in Navision.');
  const enabled = !!req.body?.enabled;
  const ex = await db('job_contact_access').where({ job_no: access.jobNo, contact_no: c.contactNo }).first();
  const row = { enabled, email: c.email, changed_by: req.user!.id, changed_at: new Date() };
  if (ex) await db('job_contact_access').where({ id: ex.id }).update(row);
  else await db('job_contact_access').insert({ job_no: access.jobNo, contact_no: c.contactNo, ...row });
  await logAction(req.user, { action: enabled ? 'contact.enable' : 'contact.disable', jobNo: access.jobNo, details: { contactNo: c.contactNo, email: c.email } });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ PHMSA operator IDs of a job (req. 17)
jobsRouter.post('/jobs/:jobNo/operator-ids', ah(async (req, res) => {
  const access = await jobAccess(req.user, String(req.params.jobNo));
  requireRcpMode(access);
  const id = String(req.body?.operatorId || '').trim();
  if (!/^\d{1,10}$/.test(id)) throw new HttpError(400, 'A PHMSA operator ID is a number');
  if (!(await db('job_operator_ids').where({ job_no: access.jobNo, phmsa_operator_id: id }).first())) await db('job_operator_ids').insert({ job_no: access.jobNo, phmsa_operator_id: id, added_by: req.user!.id, added_at: new Date() });
  await logAction(req.user, { action: 'job.addOperatorId', jobNo: access.jobNo, details: { operatorId: id } });
  res.json({ ok: true });
}));
jobsRouter.delete('/jobs/:jobNo/operator-ids/:id', ah(async (req, res) => {
  const access = await jobAccess(req.user, String(req.params.jobNo));
  requireRcpMode(access);
  await db('job_operator_ids').where({ job_no: access.jobNo, phmsa_operator_id: String(req.params.id) }).delete();
  await logAction(req.user, { action: 'job.removeOperatorId', jobNo: access.jobNo, details: { operatorId: req.params.id } });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ activities
const actOut = (a: any) => ({ id: a.id, jobNo: a.job_no, taskNo: a.task_no, scope: a.scope, type: a.type, title: a.title, body: a.body, status: a.status, rcpOnly: !!a.rcp_only, dueDate: a.due_date ? String(a.due_date).slice(0, 10) : null, createdAt: a.created_at, createdBy: a.created_by_name ?? null, completedAt: a.completed_at, updatedAt: a.updated_at, workflowVersionId: a.workflow_version_id });
export { actOut };

jobsRouter.get('/jobs/:jobNo/activities', ah(async (req, res) => {
  const access = await jobAccess(req.user, String(req.params.jobNo));
  const rows = await jobActivities(access.jobNo, access.mode === 'client');
  const ids = rows.map((r: any) => r.id);
  const files = ids.length ? await db('activity_files').whereIn('activity_id', ids).modify((q) => { if (access.mode === 'client') q.where('rcp_only', false); }).groupBy('activity_id').select('activity_id').count({ c: 'id' }) : [];
  const shared = ids.length ? await db('shared_files').whereIn('activity_id', ids).where({ withdrawn: false }).groupBy('activity_id').select('activity_id').count({ c: 'id' }) : [];
  res.json(rows.map((a: any) => ({ ...actOut(a), files: Number(files.find((f: any) => f.activity_id === a.id)?.c || 0) + (access.mode === 'client' ? Number(shared.find((f: any) => f.activity_id === a.id)?.c || 0) : 0) })));
}));

jobsRouter.post('/jobs/:jobNo/activities', ah(async (req, res) => {
  const access = await jobAccess(req.user, String(req.params.jobNo));
  requireRcpMode(access);
  const b = req.body || {};
  if (!ACTIVITY_TYPES.includes(b.type)) throw new HttpError(400, `type must be one of ${ACTIVITY_TYPES.join(', ')}`);
  if (!String(b.title || '').trim()) throw new HttpError(400, 'Title is required');
  const id = await createActivity(req.user!, { jobNo: access.jobNo, taskNo: b.taskNo || null, type: b.type, title: String(b.title).trim(), body: b.body ?? null, rcpOnly: !!b.rcpOnly, dueDate: b.dueDate || null, scope: b.scope === 'customer' ? 'customer' : undefined, jobNos: Array.isArray(b.jobNos) ? b.jobNos.map(String) : [], status: b.type === 'note' || b.type === 'logged_action' ? 'completed' : 'open' });
  await logAction(req.user, { action: b.type === 'note' ? 'note.post' : 'activity.create', jobNo: access.jobNo, activityId: id, clientVisible: !b.rcpOnly, details: { type: b.type, title: b.title, rcpOnly: !!b.rcpOnly, scope: b.scope } });
  res.json({ id });
}));

/** Activities of earlier jobs of the same customer (to link prior deliverables – requirement 5g). */
jobsRouter.get('/jobs/:jobNo/prior-activities', ah(async (req, res) => {
  const access = await jobAccess(req.user, String(req.params.jobNo));
  requireRcpMode(access);
  const j = await db('nav_jobs').where({ job_no: access.jobNo }).first();
  const nos = await rcpJobNos(req.user!);
  const q = db('activities as a').join('nav_jobs as j', 'j.job_no', 'a.job_no').where('j.corporation_no', j.corporation_no).whereNot('a.job_no', access.jobNo)
    .select('a.*', 'j.description as job_description').orderBy('a.created_at', 'desc').limit(300);
  if (nos !== 'all') q.whereIn('a.job_no', nos.length ? nos : ['']);
  if (req.query.type) q.where('a.type', String(req.query.type));
  res.json((await q).map((a: any) => ({ ...actOut(a), jobDescription: a.job_description })));
}));

jobsRouter.get('/notifications', ah(async (req, res) => {
  res.json(await db('notifications').where({ user_id: req.user!.id }).orderBy('created_at', 'desc').limit(100));
}));
jobsRouter.post('/notifications/read', ah(async (req, res) => {
  await db('notifications').where({ user_id: req.user!.id }).whereNull('read_at').update({ read_at: new Date() });
  res.json({ ok: true });
}));

/** The client's "waiting for you" list across all their jobs. */
jobsRouter.get('/my-requests', ah(async (req, res) => {
  const u = req.user!;
  if (u.mode !== 'client') return res.json([]);
  const jobs = (await clientJobs(u.email)).map((j) => j.jobNo);
  if (!jobs.length) return res.json([]);
  const rows = await db('activities').where({ rcp_only: false }).whereIn('status', ['awaiting_client', 'returned']).whereIn('job_no', jobs).orderBy('due_date');
  res.json(rows.map(actOut));
}));

export { activityAccess, json };
