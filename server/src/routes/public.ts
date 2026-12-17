import { Router } from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { ah } from '../errors.js';
import { db, json } from '../db/knex.js';
import * as W from '../services/worksheets.js';
import { visibility } from '../workflows/engine.js';
import { Definition } from '../workflows/definition.js';
import { logAction } from '../log.js';
import { uploadToItem } from './worksheets.js';

/**
 * Unique worksheet links (requirement 10): no sign-in; the token opens only its worksheet, and only until it is
 * submitted. RCP-only items are never sent.
 */
export const publicRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 10 } });
/** What the sign-in page needs before anyone is signed in. */
publicRouter.get('/info', (_req, res) => {
  res.json({ environment: config.environment, authMode: config.authMode, microsoft: !!config.entra.clientId, build: config.build });
});

const who = (l: any) => ({ email: l.email || 'unique-link', mode: 'link' as const });

publicRouter.get('/w/:token', ah(async (req, res) => {
  const { link, worksheet: ws, activity: a } = await W.worksheetByToken(String(req.params.token));
  const def = json.parse<Definition>(ws.definition_json, null as any);
  const job = await W.jobCtx(a.job_no);
  await logAction(who(link), { action: 'worksheet.linkOpen', jobNo: a.job_no, activityId: a.id, clientVisible: true, details: { worksheetId: ws.id } });
  const answers = W.clientAnswers(def, json.parse(ws.responses_json, {}));
  res.json({
    title: ws.title, status: ws.status, dueDate: ws.due_date, returnNote: ws.return_note, job: { jobNo: job.jobNo, description: job.description, customerName: job.customerName },
    definition: W.clientDefinition(def), answers, phmsa: json.parse(ws.prefill_json, {}),
    visible: await visibility(def, { answers, job, phmsa: json.parse(ws.prefill_json, {}) }, false),
    staged: await db('staged_uploads').where({ worksheet_id: ws.id }).select('id', 'name', 'scan_status as scanStatus', 'status', 'worksheet_item as item'),
  });
}));
publicRouter.put('/w/:token/answers', ah(async (req, res) => {
  const { link, worksheet: ws, activity: a } = await W.worksheetByToken(String(req.params.token));
  const answers = await W.saveAnswers(who(link) as any, ws, req.body?.answers || {}, true);
  await logAction(who(link), { action: 'worksheet.save', jobNo: a.job_no, activityId: a.id, clientVisible: true, details: { worksheetId: ws.id, items: Object.keys(req.body?.answers || {}) } });
  const def = json.parse<Definition>(ws.definition_json, null as any);
  const clean = W.clientAnswers(def, answers);
  res.json({ answers: clean, visible: await visibility(def, { answers: clean, job: await W.jobCtx(a.job_no), phmsa: json.parse(ws.prefill_json, {}) }, false) });
}));
publicRouter.post('/w/:token/files/:itemId', upload.array('files', 10), ah(async (req, res) => {
  const { link, worksheet: ws, activity: a } = await W.worksheetByToken(String(req.params.token));
  res.json(await uploadToItem(ws, a, String(req.params.itemId), (req.files as Express.Multer.File[]) || [], who(link), true));
}));
publicRouter.post('/w/:token/submit', ah(async (req, res) => {
  const { link, worksheet: ws } = await W.worksheetByToken(String(req.params.token));
  await W.submit(who(link), ws);
  res.json({ ok: true });
}));
