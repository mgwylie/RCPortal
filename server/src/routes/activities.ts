import { Router } from 'express';
import multer from 'multer';
import { db, json } from '../db/knex.js';
import { config } from '../config.js';
import { ah, HttpError } from '../errors.js';
import { jobAccess, requireRcpMode } from '../access.js';
import { logAction } from '../log.js';
import { activityAccess, activityJobs, DONE, STATUSES } from '../services/activities.js';
import { actOut } from './jobs.js';
import { userGraph } from '../graph/userToken.js';
import { sharePoint } from '../graph/sharepoint.js';
import { addSharedVersion, attach, clientDataFolder, jobFolder, registerSpItem, saveToJob, sendFile, shareVersion, stageUpload } from '../services/files.js';
import { blobs } from '../storage/blob.js';
import { stopTicklers, notifyRcp } from '../services/ticklers.js';
import { esc, sendAsUser } from '../services/mail.js';
import { jobContacts } from '../nav/sync.js';
import { getBool, getSetting } from '../settings.js';
import { clientAnswers, clientDefinition } from '../services/worksheets.js';

export const activitiesRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 20 } });
const ROLES = ['from_client', 'to_client_review', 'change_from_client', 'change_to_client', 'deliverable', 'prior_version', 'reference', 'email', 'output'];
const fileName = (f: Express.Multer.File) => Buffer.from(f.originalname, 'latin1').toString('utf8');

// ------------------------------------------------------------------ detail
activitiesRouter.get('/activities/:id', ah(async (req, res) => {
  const { activity: a, access } = await activityAccess(req.user, Number(req.params.id), req.query.job as string);
  const client = access.mode === 'client';
  const files = await db('activity_files as af').join('job_files as f', 'f.id', 'af.job_file_id').leftJoin('users as u', 'u.id', 'af.attached_by')
    .where('af.activity_id', a.id).modify((q) => { if (client) q.where('af.rcp_only', false); })
    .select('af.id as attachment_id', 'af.role', 'af.rcp_only', 'af.attached_at', 'u.display_name as attached_by', 'f.id', 'f.name', 'f.web_url', 'f.size', 'f.source', 'f.job_no');
  const shared = await db('shared_files as s').leftJoin('users as u', 'u.id', 's.created_by').where('s.activity_id', a.id).modify((q) => { if (client) q.where('s.withdrawn', false); })
    .select('s.*', 'u.display_name as by').orderBy([{ column: 's.series_key' }, { column: 's.version_no', order: 'desc' }]);
  const links = await db('activity_links as l').leftJoin('activities as t', 't.id', 'l.target_activity_id').where('l.activity_id', a.id).modify((q) => { if (client) q.where('l.rcp_only', false); })
    .select('l.*', 't.title as target_title', 't.job_no as target_job_no', 't.type as target_type');
  const ws = await db('worksheets').where({ activity_id: a.id }).first();
  const staged = await db('staged_uploads').where({ activity_id: a.id }).modify((q) => { if (client) q.where({ uploaded_by_email: req.user!.email }); }).orderBy('uploaded_at', 'desc');
  const log = await db('activity_log').where({ activity_id: a.id }).modify((q) => { if (client) q.where({ client_visible: true }); }).orderBy('at', 'desc').limit(300);
  const jobs = await activityJobs(a);
  let worksheet: any = null;
  if (ws && !(client && ws.status === 'draft')) {
    const def = json.parse<any>(ws.definition_json, null);
    const answers = json.parse<any>(ws.responses_json, {});
    worksheet = { id: ws.id, status: ws.status, title: ws.title, definition: client ? clientDefinition(def) : def, answers: client ? clientAnswers(def, answers) : answers, phmsa: json.parse(ws.prefill_json, {}), dueDate: ws.due_date, sentAt: ws.sent_at, submittedAt: ws.submitted_at, submittedBy: ws.submitted_by_email, approvedAt: ws.approved_at, returnNote: ws.return_note, recipients: client ? undefined : json.parse(ws.recipients_json, []) };
  }
  res.json({
    activity: actOut(a), access: { mode: access.mode, roles: access.roles }, jobs,
    files: files.map((f: any) => ({ attachmentId: f.attachment_id, role: f.role, rcpOnly: !!f.rcp_only, attachedAt: f.attached_at, attachedBy: f.attached_by, id: f.id, name: f.name, size: f.size, source: f.source, webUrl: client ? undefined : f.web_url })),
    shared: shared.map((s: any) => ({ id: s.id, series: s.series_key, version: s.version_no, direction: s.direction, name: s.name, size: s.size, note: s.note, withdrawn: !!s.withdrawn, createdAt: s.created_at, by: client && s.direction === 'to_client' ? 'RCP' : s.by, jobFileId: client ? undefined : s.job_file_id })),
    links: links.map((l: any) => ({ id: l.id, url: l.url, label: l.label, rcpOnly: !!l.rcp_only, targetActivityId: l.target_activity_id, targetTitle: l.target_title, targetJobNo: l.target_job_no, targetType: l.target_type })),
    staged: staged.map((s: any) => ({ id: s.id, name: s.name, size: s.size, scanStatus: s.scan_status, status: s.status, uploadedAt: s.uploaded_at, uploadedBy: s.uploaded_by_email, note: s.note, decisionNote: s.decision_note, worksheetItem: s.worksheet_item })),
    worksheet,
    log: log.map((l: any) => ({ at: l.at, user: l.user_email, action: l.action, details: client ? undefined : json.parse(l.details, null) })),
  });
}));

activitiesRouter.patch('/activities/:id', ah(async (req, res) => {
  const { activity: a, access } = await activityAccess(req.user, Number(req.params.id));
  requireRcpMode(access);
  const b = req.body || {};
  const upd: any = { updated_at: new Date() };
  if (b.title !== undefined) { if (!String(b.title).trim()) throw new HttpError(400, 'Title is required'); upd.title = String(b.title).trim().slice(0, 300); }
  if (b.body !== undefined) upd.body = b.body;
  if (b.dueDate !== undefined) upd.due_date = b.dueDate || null;
  if (b.taskNo !== undefined) { if (b.taskNo && !(await db('nav_job_tasks').where({ job_no: a.job_no, task_no: b.taskNo }).first())) throw new HttpError(400, 'Unknown task'); upd.task_no = b.taskNo || null; upd.scope = b.taskNo ? 'task' : a.scope === 'customer' ? 'customer' : 'job'; }
  if (b.rcpOnly !== undefined) {
    const ws = await db('worksheets').where({ activity_id: a.id }).first();
    if (b.rcpOnly && ws && ws.status !== 'draft') throw new HttpError(400, 'A worksheet that was sent to the client cannot be made RCP-only.');
    upd.rcp_only = !!b.rcpOnly;
  }
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) throw new HttpError(400, 'Unknown status');
    upd.status = b.status;
    if (DONE.includes(b.status)) { upd.completed_by = req.user!.id; upd.completed_at = new Date(); await stopTicklers(a.id, b.status); }
    else { upd.completed_by = null; upd.completed_at = null; }
  }
  await db('activities').where({ id: a.id }).update(upd);
  await logAction(req.user, { action: b.status ? `activity.status.${b.status}` : 'activity.update', jobNo: a.job_no, activityId: a.id, clientVisible: !a.rcp_only && !!b.status, details: b });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ links (to activities of prior jobs, URLs)
activitiesRouter.post('/activities/:id/links', ah(async (req, res) => {
  const { activity: a, access } = await activityAccess(req.user, Number(req.params.id));
  requireRcpMode(access);
  const b = req.body || {};
  const row: any = { activity_id: a.id, rcp_only: !!b.rcpOnly, created_by: req.user!.id, created_at: new Date(), label: b.label ? String(b.label).slice(0, 300) : null };
  if (b.targetActivityId) {
    const t = await activityAccess(req.user, Number(b.targetActivityId)); // the user must be able to open it
    row.target_activity_id = t.activity.id;
    row.label = row.label || t.activity.title;
  } else if (b.url) {
    if (!/^https:\/\/[^\s]+$/i.test(String(b.url))) throw new HttpError(400, 'Links must start with https://');
    row.url = String(b.url).slice(0, 1000);
  } else throw new HttpError(400, 'Choose an activity or enter a link');
  await db('activity_links').insert(row);
  await logAction(req.user, { action: 'activity.link', jobNo: a.job_no, activityId: a.id, details: { target: row.target_activity_id, url: row.url } });
  res.json({ ok: true });
}));
activitiesRouter.delete('/activities/:id/links/:linkId', ah(async (req, res) => {
  const { activity: a, access } = await activityAccess(req.user, Number(req.params.id));
  requireRcpMode(access);
  await db('activity_links').where({ id: Number(req.params.linkId), activity_id: a.id }).delete();
  await logAction(req.user, { action: 'activity.unlink', jobNo: a.job_no, activityId: a.id, details: { linkId: req.params.linkId } });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ job files (SharePoint) – RCP only
/** Files of the job: those known to the portal (with their activities) and everything else in the job folder (unattached – requirement 21). */
activitiesRouter.get('/jobs/:jobNo/files', ah(async (req, res) => {
  const access = await jobAccess(req.user, String(req.params.jobNo));
  requireRcpMode(access);
  const known = await db('job_files').where({ job_no: access.jobNo });
  const att = known.length ? await db('activity_files as af').join('activities as a', 'a.id', 'af.activity_id').whereIn('af.job_file_id', known.map((f: any) => f.id)).select('af.job_file_id', 'af.role', 'af.rcp_only', 'a.id', 'a.title') : [];
  let folder: any[] = [];
  let folderError: string | null = null;
  if (req.query.folder !== '0') {
    try {
      const auth = userGraph(req);
      const root = (await getBool('listWholeJobFolder')) ? await jobFolder(auth, access.jobNo) : await clientDataFolder(auth, access.jobNo);
      folder = (await sharePoint.list(auth, root, 4)).filter((x) => !x.isFolder);
    } catch (e: any) { folderError = e.message; if (e.details?.signIn) folderError = 'signIn'; }
  }
  const byItem = new Map(known.map((f: any) => [`${f.drive_id}|${f.item_id}`, f]));
  const files = [
    ...known.map((f: any) => ({ id: f.id, driveId: f.drive_id, itemId: f.item_id, name: f.name, size: f.size, webUrl: f.web_url, source: f.source, path: f.folder_path, createdAt: f.created_at, activities: att.filter((x: any) => x.job_file_id === f.id).map((x: any) => ({ id: x.id, title: x.title, role: x.role, rcpOnly: !!x.rcp_only })) })),
    ...folder.filter((x) => !byItem.has(`${x.driveId}|${x.id}`)).map((x) => ({ id: null, driveId: x.driveId, itemId: x.id, name: x.name, size: x.size, webUrl: x.webUrl, source: 'existing', path: x.path, createdAt: x.lastModified, activities: [] })),
  ];
  res.json({ files, folderError, subfolder: await getSetting('clientDataSubfolder') });
}));

/** RCP user uploads files into the job (straight to SharePoint – RCP users' files are not staged). */
activitiesRouter.post('/jobs/:jobNo/files', upload.array('files', 20), ah(async (req, res) => {
  const access = await jobAccess(req.user, String(req.params.jobNo));
  requireRcpMode(access);
  const files = (req.files as Express.Multer.File[]) || [];
  if (!files.length) throw new HttpError(400, 'Choose the file(s)');
  let activity: any = null;
  if (req.body?.activityId) { activity = (await activityAccess(req.user, Number(req.body.activityId))).activity; }
  const role = ROLES.includes(req.body?.role) ? req.body.role : 'reference';
  const auth = userGraph(req);
  const out = [];
  for (const f of files) {
    const r = await saveToJob(auth, req.user!, { jobNo: access.jobNo, name: fileName(f), data: f.buffer, source: 'rcp_upload', activity, role, rcpOnly: req.body?.rcpOnly === 'true' });
    out.push(r.fileId);
    await logAction(req.user, { action: 'file.upload', jobNo: access.jobNo, activityId: activity?.id, clientVisible: !!activity && !activity.rcp_only && req.body?.rcpOnly !== 'true', details: { name: fileName(f), role } });
  }
  res.json({ fileIds: out });
}));

/** A file already in the job folder becomes known to the portal (so it can be attached). */
activitiesRouter.post('/jobs/:jobNo/files/register', ah(async (req, res) => {
  const access = await jobAccess(req.user, String(req.params.jobNo));
  requireRcpMode(access);
  const auth = userGraph(req);
  const it = await sharePoint.item(auth, String(req.body?.driveId), String(req.body?.itemId));
  if (it.isFolder) throw new HttpError(400, 'Choose a file, not a folder');
  res.json({ id: await registerSpItem(access.jobNo, it, 'existing', req.user!.id) });
}));

activitiesRouter.get('/job-files/:id/download', ah(async (req, res) => {
  const f = await db('job_files').where({ id: Number(req.params.id) }).first();
  if (!f) throw new HttpError(404, 'File not found');
  requireRcpMode(await jobAccess(req.user, f.job_no));
  const data = await sharePoint.download(userGraph(req), f.drive_id, f.item_id);
  await logAction(req.user, { action: 'file.download', jobNo: f.job_no, details: { fileId: f.id, name: f.name } });
  sendFile(res, f.name, data);
}));

/**
 * Attach a job file to an activity: link (also keep other attachments), move (from another activity) or copy (a new
 * SharePoint copy attached here). The file itself stays in SharePoint (requirement 22).
 */
activitiesRouter.post('/activities/:id/files', ah(async (req, res) => {
  const { activity: a, access } = await activityAccess(req.user, Number(req.params.id));
  requireRcpMode(access);
  const b = req.body || {};
  const f = await db('job_files').where({ id: Number(b.jobFileId) }).first();
  if (!f) throw new HttpError(404, 'File not found');
  await jobAccess(req.user, f.job_no);
  const role = ROLES.includes(b.role) ? b.role : 'reference';
  const mode = ['link', 'move', 'copy'].includes(b.mode) ? b.mode : 'link';
  let fileId = f.id;
  if (mode === 'copy') {
    const auth = userGraph(req);
    const data = await sharePoint.download(auth, f.drive_id, f.item_id);
    fileId = (await saveToJob(auth, req.user!, { jobNo: a.job_no, name: f.name, data, source: 'copy', activity: a, role, rcpOnly: !!b.rcpOnly })).fileId;
  } else {
    if (mode === 'move' && b.fromActivityId) {
      const from = await activityAccess(req.user, Number(b.fromActivityId));
      await db('activity_files').where({ activity_id: from.activity.id, job_file_id: f.id }).delete();
    }
    await attach(a.id, f.id, role, !!b.rcpOnly, req.user!.id);
  }
  await logAction(req.user, { action: `file.${mode}`, jobNo: a.job_no, activityId: a.id, clientVisible: !a.rcp_only && !b.rcpOnly, details: { fileId, name: f.name, role, from: b.fromActivityId ?? null } });
  res.json({ ok: true, fileId });
}));
/** Detach: the file stays in the job (unattached). */
activitiesRouter.delete('/activities/:id/files/:attachmentId', ah(async (req, res) => {
  const { activity: a, access } = await activityAccess(req.user, Number(req.params.id));
  requireRcpMode(access);
  const af = await db('activity_files').where({ id: Number(req.params.attachmentId), activity_id: a.id }).first();
  if (!af) throw new HttpError(404, 'Not attached');
  await db('activity_files').where({ id: af.id }).delete();
  await logAction(req.user, { action: 'file.detach', jobNo: a.job_no, activityId: a.id, details: { fileId: af.job_file_id } });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ files shared with the client (requirement 29)
activitiesRouter.post('/activities/:id/share', ah(async (req, res) => {
  const { activity: a, access } = await activityAccess(req.user, Number(req.params.id));
  requireRcpMode(access);
  if (a.rcp_only) throw new HttpError(400, 'This activity is RCP-only; clients cannot see it.');
  const b = req.body || {};
  const auth = userGraph(req);
  const r = await shareVersion(auth, req.user!, { activity: a, jobFileId: Number(b.jobFileId), seriesKey: b.series || null, note: b.note || null });
  if (!(await db('activity_files').where({ activity_id: a.id, job_file_id: Number(b.jobFileId) }).first())) await attach(a.id, Number(b.jobFileId), b.role && ROLES.includes(b.role) ? b.role : 'to_client_review', false, req.user!.id);
  if (b.status) await db('activities').where({ id: a.id }).update({ status: b.status, updated_at: new Date() });
  if (Array.isArray(b.notifyContactNos) && b.notifyContactNos.length) {
    const cs = (await jobContacts(a.job_no)).filter((c) => b.notifyContactNos.includes(c.contactNo) && c.email);
    if (cs.length) await sendAsUser(auth, { to: cs.map((c) => c.email), subject: `${a.title} – file shared with you`, jobNo: a.job_no, activityId: a.id,
      html: `<p>${esc(req.user!.name)} at RCP has shared a file with you on the RCP client portal (${esc(a.title)}, version ${r.version}).</p>${b.note ? `<p>${esc(b.note)}</p>` : ''}<p><a href="${esc(`${config.baseUrl}/jobs/${encodeURIComponent(a.job_no)}/activities/${a.id}`)}">Open it on the portal</a></p>` });
  }
  await logAction(req.user, { action: 'file.shareWithClient', jobNo: a.job_no, activityId: a.id, clientVisible: true, details: { sharedFileId: r.id, version: r.version, jobFileId: b.jobFileId } });
  res.json(r);
}));

activitiesRouter.get('/shared-files/:id/download', ah(async (req, res) => {
  const s = await db('shared_files').where({ id: Number(req.params.id) }).first();
  if (!s) throw new HttpError(404, 'File not found');
  const { access } = await activityAccess(req.user, s.activity_id);
  if (access.mode === 'client' && s.withdrawn) throw new HttpError(404, 'File not found');
  const data = await blobs.get(config.storage.sharedContainer, s.blob_path);
  await logAction(req.user, { action: 'file.sharedDownload', jobNo: s.job_no, activityId: s.activity_id, clientVisible: access.mode === 'client', details: { sharedFileId: s.id, name: s.name, version: s.version_no } });
  sendFile(res, s.name, data, s.content_type);
}));
activitiesRouter.post('/shared-files/:id/withdraw', ah(async (req, res) => {
  const s = await db('shared_files').where({ id: Number(req.params.id) }).first();
  if (!s) throw new HttpError(404, 'File not found');
  const { access } = await activityAccess(req.user, s.activity_id);
  requireRcpMode(access);
  await db('shared_files').where({ id: s.id }).update({ withdrawn: true });
  await logAction(req.user, { action: 'file.withdraw', jobNo: s.job_no, activityId: s.activity_id, details: { sharedFileId: s.id } });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ uploads from clients (staged – requirement 19)
activitiesRouter.post('/activities/:id/uploads', upload.array('files', 20), ah(async (req, res) => {
  const { activity: a, access } = await activityAccess(req.user, Number(req.params.id));
  if (access.mode !== 'client') throw new HttpError(400, 'RCP users add files with "Add files" (they go straight to SharePoint).');
  if (['completed', 'cancelled'].includes(a.status)) throw new HttpError(409, 'This activity is closed.');
  const files = (req.files as Express.Multer.File[]) || [];
  if (!files.length) throw new HttpError(400, 'Choose the file(s)');
  const series = req.body?.series ? String(req.body.series) : null;
  if (series && !(await db('shared_files').where({ series_key: series, activity_id: a.id, withdrawn: false }).first())) throw new HttpError(404, 'Shared file not found');
  const ids = [];
  for (const f of files) ids.push(await stageUpload(req.user!, { jobNo: a.job_no, name: fileName(f), data: f.buffer, contentType: f.mimetype, activityId: a.id, seriesKey: series, note: req.body?.note || null }));
  if (['awaiting_client', 'open', 'returned'].includes(a.status)) await db('activities').where({ id: a.id }).update({ status: 'received', updated_at: new Date() });
  await logAction(req.user, { action: series ? 'file.clientChangedVersion' : 'file.clientUpload', jobNo: a.job_no, activityId: a.id, clientVisible: true, details: { names: files.map(fileName), stagedIds: ids } });
  await notifyRcp(a, `${req.user!.email} uploaded ${files.length} file(s) to "${a.title}" (job ${a.job_no}) – waiting for approval`, false);
  res.json({ stagedIds: ids });
}));

/** Files uploaded by clients waiting for an RCP decision. */
activitiesRouter.get('/jobs/:jobNo/staged', ah(async (req, res) => {
  const access = await jobAccess(req.user, String(req.params.jobNo));
  requireRcpMode(access);
  const rows = await db('staged_uploads as s').leftJoin('activities as a', 'a.id', 's.activity_id').where('s.job_no', access.jobNo)
    .modify((q) => { if (req.query.all !== '1') q.where('s.status', 'pending'); }).select('s.*', 'a.title as activity_title').orderBy('s.uploaded_at', 'desc');
  res.json(rows.map((s: any) => ({ id: s.id, name: s.name, size: s.size, scanStatus: s.scan_status, scanDetail: s.scan_detail, status: s.status, uploadedAt: s.uploaded_at, uploadedBy: s.uploaded_by_email, note: s.note, activityId: s.activity_id, activityTitle: s.activity_title, worksheetId: s.worksheet_id, worksheetItem: s.worksheet_item, series: s.series_key, decisionNote: s.decision_note })));
}));
async function stagedFor(req: any) {
  const s = await db('staged_uploads').where({ id: Number(req.params.id) }).first();
  if (!s) throw new HttpError(404, 'Upload not found');
  requireRcpMode(await jobAccess(req.user, s.job_no));
  return s;
}
activitiesRouter.get('/staged/:id/download', ah(async (req, res) => {
  const s = await stagedFor(req);
  if (s.scan_status !== 'clean') throw new HttpError(409, s.scan_status === 'malicious' ? 'This file was found to be malicious and was removed.' : 'The file has not been cleared by the malware scan yet.');
  sendFile(res, s.name, await blobs.get(config.storage.stagingContainer, s.blob_path), s.content_type);
}));
/**
 * Approve: the file is written into the job's SharePoint folder with the approver's access, then removed from blob
 * storage. It can be attached to its activity, another activity, or left unattached; a changed version of a shared file
 * also becomes the next version of that file.
 */
activitiesRouter.post('/staged/:id/approve', ah(async (req, res) => {
  const s = await stagedFor(req);
  if (s.status !== 'pending') throw new HttpError(409, 'Already decided');
  if (s.scan_status !== 'clean') throw new HttpError(409, 'Only files with a clean malware scan can be posted.');
  const b = req.body || {};
  const target = b.activityId === null || b.activityId === '' ? null : b.activityId ? Number(b.activityId) : s.activity_id;
  const activity = target ? (await activityAccess(req.user, target)).activity : null;
  const data = await blobs.get(config.storage.stagingContainer, s.blob_path);
  const role = ROLES.includes(b.role) ? b.role : s.series_key ? 'change_from_client' : 'from_client';
  const auth = userGraph(req);
  const r = await saveToJob(auth, req.user!, { jobNo: s.job_no, name: s.name, data, source: 'client_upload', activity, role, rcpOnly: !!b.rcpOnly });
  if (s.series_key) {
    const first = await db('shared_files').where({ series_key: s.series_key }).first();
    const act = await db('activities').where({ id: first.activity_id }).first();
    await addSharedVersion(req.user!.id, { activity: act, jobFileId: r.fileId, name: s.name, data, contentType: s.content_type, direction: 'from_client', seriesKey: s.series_key, note: s.note });
  }
  if (s.worksheet_id) {
    const ws = await db('worksheets').where({ id: s.worksheet_id }).first();
    const answers = json.parse<Record<string, any>>(ws.responses_json, {});
    const list = Array.isArray(answers[s.worksheet_item]) ? answers[s.worksheet_item] : [];
    for (const x of list) if (x?.stagedId === s.id) x.jobFileId = r.fileId;
    await db('worksheets').where({ id: ws.id }).update({ responses_json: JSON.stringify(answers) });
  }
  await db('staged_uploads').where({ id: s.id }).update({ status: 'approved', decided_by: req.user!.id, decided_at: new Date(), decision_note: b.note || null, job_file_id: r.fileId });
  await blobs.del(config.storage.stagingContainer, s.blob_path);
  await logAction(req.user, { action: 'upload.approve', jobNo: s.job_no, activityId: activity?.id ?? s.activity_id, clientVisible: !!activity && !activity.rcp_only, details: { stagedId: s.id, name: s.name, fileId: r.fileId, attachedTo: activity?.id ?? null } });
  res.json({ ok: true, fileId: r.fileId });
}));
activitiesRouter.post('/staged/:id/reject', ah(async (req, res) => {
  const s = await stagedFor(req);
  if (s.status !== 'pending') throw new HttpError(409, 'Already decided');
  await db('staged_uploads').where({ id: s.id }).update({ status: 'rejected', decided_by: req.user!.id, decided_at: new Date(), decision_note: req.body?.note || null });
  await blobs.del(config.storage.stagingContainer, s.blob_path);
  await logAction(req.user, { action: 'upload.reject', jobNo: s.job_no, activityId: s.activity_id, clientVisible: true, details: { stagedId: s.id, name: s.name, note: req.body?.note } });
  res.json({ ok: true });
}));

/** Complete an activity (also from the Outlook add-in). */
activitiesRouter.post('/activities/:id/complete', ah(async (req, res) => {
  const { activity: a, access } = await activityAccess(req.user, Number(req.params.id));
  requireRcpMode(access);
  await db('activities').where({ id: a.id }).update({ status: 'completed', completed_by: req.user!.id, completed_at: new Date(), updated_at: new Date() });
  await stopTicklers(a.id, 'completed');
  await logAction(req.user, { action: 'activity.complete', jobNo: a.job_no, activityId: a.id, clientVisible: !a.rcp_only });
  res.json({ ok: true });
}));
