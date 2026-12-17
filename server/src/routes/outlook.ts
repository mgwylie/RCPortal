import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import { db } from '../db/knex.js';
import { config, isRcpEmail } from '../config.js';
import { ah, HttpError } from '../errors.js';
import { msalClient, fixedGraph, graph, GraphAuth } from '../graph/userToken.js';
import { upsertUser } from '../auth/users.js';
import { jobAccess, rcpJobNos, requireRcpMode } from '../access.js';
import { activityAccess, createActivity, DONE } from '../services/activities.js';
import { saveToJob } from '../services/files.js';
import { stopTicklers } from '../services/ticklers.js';
import { logAction } from '../log.js';
import type { PortalUser } from '../types.js';

/**
 * The RCPortal Outlook add-in (requirement 26) – a separate add-in from RCPTime's, with the same posting model:
 * the full e-mail (.eml, attachments inside) and/or its attachments are saved into the job's SharePoint folder
 * (client data subfolder) with the user's own Microsoft access, then attached to an activity (optionally marked
 * completed), logged as a new "logged action" activity, or left unattached in the job.
 *
 * Authentication: the add-in sends its Office SSO token as a bearer token on every call. The server exchanges it
 * on behalf of the user (MSAL OBO) for a Graph token – which also validates it – and caches the result until it
 * expires. Only RCP accounts of RCP's tenant are accepted. Internal (staff-only) feature: no client access.
 */
export const outlookRouter = Router();

const GRAPH_SCOPES = ['https://graph.microsoft.com/User.Read', 'https://graph.microsoft.com/Mail.Read', 'https://graph.microsoft.com/Files.ReadWrite.All'];
const cache = new Map<string, { user: PortalUser; graph: GraphAuth; exp: number }>();
declare module 'express-serve-static-core' { interface Request { addinGraph?: GraphAuth } }

async function addinAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) throw new HttpError(401, 'Sign in to Outlook with your RCP account');
    const key = crypto.createHash('sha256').update(token).digest('hex');
    for (const [k, v] of cache) if (v.exp < Date.now()) cache.delete(k);
    let hit = cache.get(key);
    if (!hit) {
      let email: string, name: string, oid: string | undefined, tid: string | undefined, gAuth: GraphAuth, exp: number;
      if (config.authMode === 'dev' && token.startsWith('dev:')) {
        email = token.slice(4).toLowerCase(); name = email; gAuth = fixedGraph('dev', email); exp = Date.now() + 3600_000;
      } else {
        if (!config.entra.clientId) throw new HttpError(503, 'Microsoft sign-in is not configured');
        let r;
        try { r = await msalClient(config.entra.rcpTenantId).acquireTokenOnBehalfOf({ oboAssertion: token, scopes: GRAPH_SCOPES }); }
        catch (e: any) { throw new HttpError(401, `Outlook sign-in was not accepted (${e?.errorCode || e?.message || 'error'})`); }
        if (!r?.accessToken) throw new HttpError(401, 'Outlook sign-in was not accepted');
        tid = (r.account?.tenantId || r.tenantId || '').toLowerCase();
        if (tid !== config.entra.rcpTenantId) throw new HttpError(403, 'The RCPortal Outlook add-in is for RCP accounts only');
        const me = await graph(r.accessToken, '/me?$select=id,displayName,mail,userPrincipalName');
        email = String(me.mail || me.userPrincipalName || '').toLowerCase(); name = me.displayName || email; oid = me.id;
        gAuth = fixedGraph(r.accessToken, email); exp = (r.expiresOn?.getTime() ?? Date.now() + 1800_000) - 120_000;
      }
      if (!isRcpEmail(email)) throw new HttpError(403, 'The RCPortal Outlook add-in is for RCP accounts only');
      const u = await upsertUser(email, name, { oid, tid });
      if (!u.is_active) throw new HttpError(403, 'Your RCPortal account is disabled');
      const user: PortalUser = { id: u.id, email: u.email, name: u.display_name || email, kind: 'rcp', mode: 'rcp', isAdmin: !!u.is_admin, resourceNo: u.nav_resource_no || null, canClientMode: false };
      hit = { user, graph: gAuth, exp };
      cache.set(key, hit);
    }
    req.user = hit.user;
    req.addinGraph = hit.graph;
    next();
  } catch (e) { next(e); }
}
outlookRouter.use(addinAuth);

outlookRouter.get('/me', (req, res) => { res.json({ email: req.user!.email, name: req.user!.name, environment: config.environment }); });

/** The user's jobs (recently active first), searchable by number, description or customer. */
outlookRouter.get('/jobs', ah(async (req, res) => {
  const nos = await rcpJobNos(req.user!);
  const q = String(req.query.q || '').trim();
  const rows = await db('nav_jobs').where({ is_active: true })
    .modify((x) => { if (nos !== 'all') x.whereIn('job_no', nos.length ? nos : ['-']); })
    .modify((x) => { if (q) x.where((w) => w.where('job_no', 'like', `%${q}%`).orWhere('description', 'like', `%${q}%`).orWhere('customer_name', 'like', `%${q}%`)); })
    .orderBy('job_no', 'desc').limit(100).select('job_no', 'description', 'customer_name');
  res.json(rows.map((j: any) => ({ jobNo: j.job_no, description: j.description, customerName: j.customer_name })));
}));
outlookRouter.get('/jobs/:jobNo/tasks', ah(async (req, res) => {
  const a = await jobAccess(req.user, String(req.params.jobNo));
  requireRcpMode(a);
  res.json((await db('nav_job_tasks').where({ job_no: a.jobNo }).orderBy('task_no')).map((t: any) => ({ taskNo: t.task_no, description: t.description, taskType: t.task_type })));
}));
outlookRouter.get('/jobs/:jobNo/activities', ah(async (req, res) => {
  const a = await jobAccess(req.user, String(req.params.jobNo));
  requireRcpMode(a);
  const rows = await db('activities').where({ job_no: a.jobNo }).whereNotIn('status', ['completed', 'cancelled'])
    .modify((x) => { if (req.query.taskNo) x.where({ task_no: String(req.query.taskNo) }); })
    .orderBy('updated_at', 'desc').limit(200).select('id', 'title', 'type', 'task_no', 'status', 'rcp_only');
  res.json(rows.map((r: any) => ({ id: r.id, title: r.title, type: r.type, taskNo: r.task_no, status: r.status, rcpOnly: !!r.rcp_only })));
}));

const fileStamp = (d: string | undefined) => (d ? new Date(d) : new Date()).toISOString().slice(0, 16).replace('T', ' ').replace(':', '');

/**
 * Post the current e-mail. Body: { itemId (REST id), jobNo, mode: 'email' | 'attachments' | 'both', attachmentNames?,
 * taskNo?, activityId?, newActivity?: { title, rcpOnly }, complete?, rcpOnly? }.
 */
outlookRouter.post('/post', ah(async (req, res) => {
  const b = req.body || {};
  const access = await jobAccess(req.user, String(b.jobNo || ''));
  requireRcpMode(access);
  const mode = ['email', 'attachments', 'both'].includes(b.mode) ? b.mode : 'email';
  const auth = req.addinGraph!;
  const itemId = String(b.itemId || '');
  if (!itemId && !(config.authMode === 'dev' && b.devEml)) throw new HttpError(400, 'No e-mail selected');

  // the e-mail's metadata and content
  let subject = 'E-mail', received: string | undefined, from = '';
  let eml: Buffer | null = null;
  let atts: { name: string; data: Buffer }[] = [];
  if (config.authMode === 'dev' && b.devEml) {
    eml = Buffer.from(String(b.devEml), 'base64'); subject = b.devSubject || subject;
    atts = (b.devAttachments || []).map((x: any) => ({ name: x.name, data: Buffer.from(x.base64, 'base64') }));
  } else {
    const id = encodeURIComponent(itemId);
    const m = await graph(auth, `/me/messages/${id}?$select=subject,receivedDateTime,from,hasAttachments`);
    subject = m.subject || subject; received = m.receivedDateTime; from = m.from?.emailAddress?.address || '';
    if (mode !== 'attachments') eml = Buffer.from(await (await graph(auth, `/me/messages/${id}/$value`, { raw: true })).arrayBuffer());
    if (mode !== 'email' && m.hasAttachments) {
      const list = (await graph(auth, `/me/messages/${id}/attachments?$select=id,name,size,isInline`)).value || [];
      const wanted = Array.isArray(b.attachmentNames) && b.attachmentNames.length ? new Set(b.attachmentNames.map(String)) : null;
      for (const x of list) {
        if (x['@odata.type'] !== '#microsoft.graph.fileAttachment' || x.isInline || (wanted && !wanted.has(x.name))) continue;
        const full = await graph(auth, `/me/messages/${id}/attachments/${encodeURIComponent(x.id)}`);
        if (full.contentBytes) atts.push({ name: full.name, data: Buffer.from(full.contentBytes, 'base64') });
      }
    }
  }
  if (!eml && !atts.length) throw new HttpError(400, 'The e-mail has no attachments to post');

  // where it goes: an existing activity, a new "logged action" activity, or unattached in the job
  let activity: any = null;
  if (b.activityId) {
    activity = (await activityAccess(req.user, Number(b.activityId))).activity;
    if (!(await db('activity_jobs').where({ activity_id: activity.id, job_no: access.jobNo }).first()) && activity.job_no !== access.jobNo) throw new HttpError(400, 'The activity is not on this job');
  } else if (b.newActivity?.title || b.logAsActivity) {
    const id = await createActivity(req.user!, { jobNo: access.jobNo, taskNo: b.taskNo || null, type: 'logged_action', title: String(b.newActivity?.title || subject).slice(0, 300), body: from ? `From ${from}${received ? `, received ${received}` : ''}` : null, rcpOnly: b.newActivity?.rcpOnly ?? true, status: 'completed' });
    activity = await db('activities').where({ id }).first();
  }

  const saved: { name: string; fileId: number; webUrl?: string }[] = [];
  const base = `${fileStamp(received)} ${subject}`.slice(0, 150);
  if (eml) {
    const r = await saveToJob(auth, req.user!, { jobNo: access.jobNo, name: `${base}.eml`, data: eml, source: 'outlook', activity, role: 'email', rcpOnly: !!b.rcpOnly });
    saved.push({ name: `${base}.eml`, fileId: r.fileId, webUrl: r.item.webUrl });
  }
  for (const x of atts) {
    const r = await saveToJob(auth, req.user!, { jobNo: access.jobNo, name: x.name, data: x.data, source: 'outlook', activity, role: b.role || 'reference', rcpOnly: !!b.rcpOnly });
    saved.push({ name: x.name, fileId: r.fileId, webUrl: r.item.webUrl });
  }
  if (activity && b.complete && !DONE.includes(activity.status)) {
    await db('activities').where({ id: activity.id }).update({ status: 'completed', completed_by: req.user!.id, completed_at: new Date(), updated_at: new Date() });
    await stopTicklers(activity.id, 'completed');
  }
  await logAction(req.user, { action: 'outlook.post', jobNo: access.jobNo, activityId: activity?.id, clientVisible: !!activity && !activity.rcp_only && !b.rcpOnly, details: { subject, mode, files: saved.map((s) => s.name), completed: !!b.complete } });
  res.json({ saved, activityId: activity?.id ?? null, unattached: !activity });
}));
