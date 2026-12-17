import { Router } from 'express';
import multer from 'multer';
import { db, json } from '../db/knex.js';
import { config } from '../config.js';
import { ah, HttpError } from '../errors.js';
import { jobAccess, requireRcpMode } from '../access.js';
import { activityAccess } from '../services/activities.js';
import { userGraph } from '../graph/userToken.js';
import * as W from '../services/worksheets.js';
import { stageUpload } from '../services/files.js';
import { logAction } from '../log.js';
import { renderOutputs, visibility } from '../workflows/engine.js';
import { Definition } from '../workflows/definition.js';
import { notifyRcp } from '../services/ticklers.js';
import { sendFile } from '../services/files.js';

export const worksheetsRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 10 } });
export const fileName = (f: Express.Multer.File) => Buffer.from(f.originalname, 'latin1').toString('utf8');

async function load(req: any) {
  const ws = await db('worksheets').where({ id: Number(req.params.id) }).first();
  if (!ws) throw new HttpError(404, 'Worksheet not found');
  const { activity, access } = await activityAccess(req.user, ws.activity_id);
  if (access.mode === 'client' && ws.status === 'draft') throw new HttpError(404, 'Worksheet not found');
  return { ws, activity, access };
}

/** New worksheet (draft) from a workflow – the RCP user can edit it before sending. */
worksheetsRouter.post('/jobs/:jobNo/worksheets', ah(async (req, res) => {
  const access = await jobAccess(req.user, String(req.params.jobNo));
  requireRcpMode(access);
  const b = req.body || {};
  res.json(await W.createFromWorkflow(req.user!, { jobNo: access.jobNo, workflowId: Number(b.workflowId), taskNo: b.taskNo || null, title: b.title, rcpOnly: !!b.rcpOnly }));
}));

/** Workflows offered for a task: those attached to the task's line type first, then the rest. */
worksheetsRouter.get('/jobs/:jobNo/workflow-choices', ah(async (req, res) => {
  const access = await jobAccess(req.user, String(req.params.jobNo));
  requireRcpMode(access);
  const task = req.query.taskNo ? await db('nav_job_tasks').where({ job_no: access.jobNo, task_no: String(req.query.taskNo) }).first() : null;
  const wfs = await db('workflows as w').join('workflow_versions as v', 'v.workflow_id', 'w.id').where({ 'w.archived': false, 'v.status': 'published' }).select('w.id', 'w.key', 'w.name', 'w.kind', 'w.description').distinct();
  const types = await db('workflow_task_types');
  res.json(wfs.map((w: any) => {
    const t = types.filter((x: any) => x.workflow_id === w.id).map((x: any) => x.task_type);
    return { ...w, taskTypes: t, suggested: !!task?.task_type && t.includes(task.task_type) };
  }).sort((a: any, b: any) => Number(b.suggested) - Number(a.suggested) || a.name.localeCompare(b.name)));
}));

worksheetsRouter.put('/worksheets/:id/definition', ah(async (req, res) => {
  const { ws, access } = await load(req);
  requireRcpMode(access);
  await W.updateDefinition(req.user!, ws, req.body?.definition as Definition);
  res.json({ ok: true });
}));

worksheetsRouter.put('/worksheets/:id/answers', ah(async (req, res) => {
  const { ws, activity, access } = await load(req);
  const client = access.mode === 'client';
  const answers = await W.saveAnswers(req.user! as any, ws, req.body?.answers || {}, client);
  await logAction(req.user, { action: 'worksheet.save', jobNo: activity.job_no, activityId: activity.id, clientVisible: client, details: { worksheetId: ws.id, items: Object.keys(req.body?.answers || {}) } });
  const def = json.parse<Definition>(ws.definition_json, null as any);
  res.json({ answers: client ? W.clientAnswers(def, answers) : answers });
}));

/** Which sections/items are visible given the current answers (conditions are JSONata, evaluated on the server). */
worksheetsRouter.post('/worksheets/:id/visibility', ah(async (req, res) => {
  const { ws, activity, access } = await load(req);
  const def = json.parse<Definition>(ws.definition_json, null as any);
  res.json(await visibility(def, { answers: req.body?.answers || {}, job: await W.jobCtx(activity.job_no), phmsa: json.parse(ws.prefill_json, {}) }, access.mode === 'rcp'));
}));

worksheetsRouter.post('/worksheets/:id/send', ah(async (req, res) => {
  const { ws, access } = await load(req);
  requireRcpMode(access);
  const b = req.body || {};
  await W.send(userGraph(req), req.user!, ws, { contactNos: b.contactNos || [], extraEmails: b.extraEmails || [], message: b.message, dueDate: b.dueDate || null, uniqueLinks: !!b.uniqueLinks, tickler: b.tickler !== false });
  res.json({ ok: true });
}));

/** A unique link for one more person (or to copy) – opens only this worksheet, only until it is submitted. */
worksheetsRouter.post('/worksheets/:id/links', ah(async (req, res) => {
  const { ws, activity, access } = await load(req);
  requireRcpMode(access);
  if (!W.OPEN_FOR_CLIENT.includes(ws.status)) throw new HttpError(409, 'Send the worksheet first.');
  const r = await W.createLink(req.user!.id, ws.id, req.body?.email || null);
  await logAction(req.user, { action: 'worksheet.link', jobNo: activity.job_no, activityId: activity.id, details: { worksheetId: ws.id, email: req.body?.email || null } });
  res.json(r);
}));
worksheetsRouter.get('/worksheets/:id/links', ah(async (req, res) => {
  const { ws, access } = await load(req);
  requireRcpMode(access);
  res.json(await db('worksheet_links').where({ worksheet_id: ws.id }).select('id', 'email', 'expires_at', 'revoked', 'created_at', 'last_used_at'));
}));
worksheetsRouter.post('/worksheets/:id/links/:linkId/revoke', ah(async (req, res) => {
  const { ws, activity, access } = await load(req);
  requireRcpMode(access);
  await db('worksheet_links').where({ id: Number(req.params.linkId), worksheet_id: ws.id }).update({ revoked: true });
  await logAction(req.user, { action: 'worksheet.linkRevoke', jobNo: activity.job_no, activityId: activity.id, details: { linkId: req.params.linkId } });
  res.json({ ok: true });
}));

worksheetsRouter.post('/worksheets/:id/submit', ah(async (req, res) => {
  const { ws, access } = await load(req);
  await W.submit({ id: req.user!.id, email: req.user!.email, mode: access.mode }, ws);
  res.json({ ok: true });
}));
worksheetsRouter.post('/worksheets/:id/return', ah(async (req, res) => {
  const { ws, access } = await load(req);
  requireRcpMode(access);
  await W.returnToClient(userGraph(req), req.user!, ws, String(req.body?.note || ''));
  res.json({ ok: true });
}));
worksheetsRouter.post('/worksheets/:id/approve', ah(async (req, res) => {
  const { ws, access } = await load(req);
  requireRcpMode(access);
  res.json(await W.approve(userGraph(req), req.user!, ws));
}));

/** Preview an output (PDF/Word/Excel) from the current answers without saving it. */
worksheetsRouter.get('/worksheets/:id/outputs/:outputId', ah(async (req, res) => {
  const { ws, activity, access } = await load(req);
  requireRcpMode(access);
  const def = json.parse<Definition>(ws.definition_json, null as any);
  const one = { ...def, outputs: (def.outputs || []).filter((o) => o.id === req.params.outputId) };
  if (!one.outputs.length) throw new HttpError(404, 'Output not found');
  const [o] = await renderOutputs(one, { answers: json.parse(ws.responses_json, {}), job: await W.jobCtx(activity.job_no), phmsa: json.parse(ws.prefill_json, {}), worksheet: { title: ws.title } }, `RCPortal preview · ${new Date().toISOString().slice(0, 10)}`);
  sendFile(res, o.fileName, o.data, o.contentType);
}));

/** Client upload into a file item of the worksheet (staged and scanned, posted when RCP approves). */
worksheetsRouter.post('/worksheets/:id/files/:itemId', upload.array('files', 10), ah(async (req, res) => {
  const { ws, activity, access } = await load(req);
  res.json(await uploadToItem(ws, activity, String(req.params.itemId), (req.files as Express.Multer.File[]) || [], req.user!, access.mode === 'client'));
}));

export async function uploadToItem(ws: any, activity: any, itemId: string, files: Express.Multer.File[], who: { email: string; id?: number; mode?: string } | any, client: boolean) {
  if (!W.OPEN_FOR_CLIENT.includes(ws.status) && client) throw new HttpError(409, 'This worksheet is not open for answers.');
  const def = json.parse<Definition>(ws.definition_json, null as any);
  const item = def.sections.flatMap((s) => s.items).find((i) => i.id === itemId && i.type === 'file');
  if (!item || (client && item.rcpOnly)) throw new HttpError(404, 'Question not found');
  if (!files.length) throw new HttpError(400, 'Choose the file(s)');
  const out = [];
  for (const f of files) {
    const id = await stageUpload(who, { jobNo: activity.job_no, name: fileName(f), data: f.buffer, contentType: f.mimetype, activityId: activity.id, worksheetId: ws.id, worksheetItem: itemId });
    const fresh = await db('worksheets').where({ id: ws.id }).first();
    await W.attachUploadToAnswer(fresh, itemId, { id, name: fileName(f) });
    out.push({ stagedId: id, name: fileName(f) });
  }
  await logAction(who, { action: 'worksheet.upload', jobNo: activity.job_no, activityId: activity.id, clientVisible: true, details: { worksheetId: ws.id, item: itemId, names: files.map(fileName) } });
  if (client) await notifyRcp(activity, `${who.email} uploaded ${files.length} file(s) to "${ws.title}" (job ${activity.job_no}) – waiting for approval`, false);
  return { files: out };
}
