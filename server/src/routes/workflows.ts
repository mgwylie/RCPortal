import { Router } from 'express';
import express from 'express';
import { db, insertId, json } from '../db/knex.js';
import { ah, HttpError } from '../errors.js';
import { logAction } from '../log.js';
import { requireAdmin, requireRcp } from './guards.js';
import { blankDefinition, Definition, KINDS } from '../workflows/definition.js';
import { initialAnswers, renderOutputs, validateDefinition } from '../workflows/engine.js';
import { fromXml, toXml, WorkflowDoc } from '../workflows/xml.js';
import { aiGuide } from '../workflows/aiGuide.js';
import { phmsaFieldCatalogue, phmsaValues } from '../phmsa/values.js';
import { sendFile } from '../services/files.js';

/**
 * Workflow templates (requirement 6). Every RCP user can see them and use them on jobs; administrators edit, publish,
 * import and export. Versions are immutable once published; worksheets keep a copy of the version they came from.
 */
export const workflowsRouter = Router();
workflowsRouter.use('/workflows', requireRcp);

const KEY = /^[a-z0-9][a-z0-9-]{1,79}$/;

async function full(id: number) {
  const w = await db('workflows').where({ id }).first();
  if (!w) throw new HttpError(404, 'Workflow not found');
  const versions = await db('workflow_versions').where({ workflow_id: id }).orderBy('id', 'desc').select('id', 'version_no', 'status', 'change_note', 'saved_at', 'published_at');
  const types = (await db('workflow_task_types').where({ workflow_id: id })).map((t: any) => t.task_type);
  const draft = await db('workflow_versions').where({ workflow_id: id, status: 'draft' }).first();
  const pub = await db('workflow_versions').where({ workflow_id: id, status: 'published' }).orderBy('version_no', 'desc').first();
  const cur = draft || pub;
  return { workflow: w, taskTypes: types, versions, draftId: draft?.id ?? null, publishedVersion: pub?.version_no ?? null, definition: cur ? json.parse<Definition>(cur.definition_json, null as any) : null };
}
function doc(f: Awaited<ReturnType<typeof full>>): WorkflowDoc {
  return { key: f.workflow.key, name: f.workflow.name, description: f.workflow.description ?? undefined, taskTypes: f.taskTypes, definition: f.definition! };
}

workflowsRouter.get('/workflows', ah(async (req, res) => {
  const rows = await db('workflows').modify((q) => { if (req.query.archived !== '1') q.where({ archived: false }); }).orderBy('name');
  const vs = await db('workflow_versions').select('workflow_id', 'status', 'version_no');
  const tt = await db('workflow_task_types');
  const usage = await db('worksheets as s').join('workflow_versions as v', 'v.id', 's.workflow_version_id').groupBy('v.workflow_id').select('v.workflow_id').count({ n: '*' });
  res.json(rows.map((w: any) => ({
    id: w.id, key: w.key, name: w.name, kind: w.kind, description: w.description, archived: !!w.archived,
    publishedVersion: Math.max(0, ...vs.filter((v: any) => v.workflow_id === w.id && v.status === 'published').map((v: any) => v.version_no)) || null,
    hasDraft: vs.some((v: any) => v.workflow_id === w.id && v.status === 'draft'),
    taskTypes: tt.filter((t: any) => t.workflow_id === w.id).map((t: any) => t.task_type),
    used: Number(usage.find((u: any) => u.workflow_id === w.id)?.n || 0),
  })));
}));
workflowsRouter.get('/workflows/task-types', ah(async (_req, res) => {
  // task line types = the Sub-Service Codes on the job task lines (Navision), with their names
  const rows = await db('nav_job_tasks').whereNotNull('task_type').distinct('task_type', 'task_type_name').orderBy('task_type');
  const seen = new Map<string, string>();
  for (const r of rows as any[]) if (r.task_type && !seen.get(r.task_type)) seen.set(r.task_type, r.task_type_name || '');
  res.json([...seen].map(([code, name]) => ({ code, name })));
}));
workflowsRouter.get('/workflows/phmsa-fields', ah(async (_req, res) => {
  try { res.json(await phmsaFieldCatalogue()); } catch (e: any) { res.json([]); }
}));
workflowsRouter.get('/workflows/:id', ah(async (req, res) => { res.json(await full(Number(req.params.id))); }));
workflowsRouter.get('/workflows/:id/versions/:vid', ah(async (req, res) => {
  const v = await db('workflow_versions').where({ id: Number(req.params.vid), workflow_id: Number(req.params.id) }).first();
  if (!v) throw new HttpError(404, 'Version not found');
  res.json({ ...v, definition: json.parse(v.definition_json, null), definition_json: undefined });
}));

async function create(user: any, w: WorkflowDoc, status: 'draft' | 'published', note: string) {
  if (!KEY.test(w.key)) throw new HttpError(400, 'The key must be lowercase letters, digits and dashes');
  if (await db('workflows').where({ key: w.key }).first()) throw new HttpError(409, `A workflow with key "${w.key}" already exists`);
  const issues = await validateDefinition(w.definition);
  if (issues.length) throw new HttpError(400, 'The workflow has problems', issues);
  const id = await insertId('workflows', { key: w.key, name: w.name.slice(0, 200), kind: w.definition.kind, description: w.description ?? null, archived: false, created_by: user.id, created_at: new Date() });
  await insertId('workflow_versions', { workflow_id: id, version_no: status === 'published' ? 1 : null, status, definition_json: JSON.stringify(w.definition), change_note: note, saved_by: user.id, saved_at: new Date(), published_by: status === 'published' ? user.id : null, published_at: status === 'published' ? new Date() : null });
  for (const t of [...new Set(w.taskTypes)]) await db('workflow_task_types').insert({ workflow_id: id, task_type: String(t).slice(0, 60) });
  return id;
}

workflowsRouter.post('/workflows', requireAdmin, ah(async (req, res) => {
  const b = req.body || {};
  const kind = KINDS.includes(b.kind) ? b.kind : 'worksheet';
  const def = b.definition || blankDefinition(kind, b.name || 'New workflow');
  const id = await create(req.user, { key: b.key, name: b.name || def.title, description: b.description, taskTypes: b.taskTypes || [], definition: def }, 'draft', 'Created');
  await logAction(req.user, { action: 'workflow.create', details: { id, key: b.key } });
  res.json({ id });
}));

/** Save the draft (a new draft version is started from the published one when needed). */
workflowsRouter.put('/workflows/:id', requireAdmin, ah(async (req, res) => {
  const f = await full(Number(req.params.id));
  const b = req.body || {};
  const upd: any = {};
  if (b.name) upd.name = String(b.name).slice(0, 200);
  if (b.description !== undefined) upd.description = b.description || null;
  if (b.definition) {
    const issues = await validateDefinition(b.definition);
    if (issues.length && !b.allowInvalidDraft) throw new HttpError(400, 'The workflow has problems', issues);
    upd.kind = b.definition.kind;
    if (f.draftId) await db('workflow_versions').where({ id: f.draftId }).update({ definition_json: JSON.stringify(b.definition), change_note: b.changeNote ?? null, saved_by: req.user!.id, saved_at: new Date() });
    else await insertId('workflow_versions', { workflow_id: f.workflow.id, version_no: null, status: 'draft', definition_json: JSON.stringify(b.definition), change_note: b.changeNote ?? null, saved_by: req.user!.id, saved_at: new Date() });
  }
  if (Object.keys(upd).length) await db('workflows').where({ id: f.workflow.id }).update(upd);
  if (Array.isArray(b.taskTypes)) {
    await db('workflow_task_types').where({ workflow_id: f.workflow.id }).delete();
    for (const t of [...new Set(b.taskTypes.map(String))]) await db('workflow_task_types').insert({ workflow_id: f.workflow.id, task_type: (t as string).slice(0, 60) });
  }
  await logAction(req.user, { action: 'workflow.save', details: { id: f.workflow.id, taskTypes: b.taskTypes } });
  res.json({ ok: true });
}));

workflowsRouter.post('/workflows/:id/publish', requireAdmin, ah(async (req, res) => {
  const f = await full(Number(req.params.id));
  if (!f.draftId) throw new HttpError(400, 'There is no draft to publish');
  const issues = await validateDefinition(f.definition);
  if (issues.length) throw new HttpError(400, 'The workflow has problems', issues);
  const n = (f.publishedVersion || 0) + 1;
  await db.transaction(async (t) => {
    await t('workflow_versions').where({ workflow_id: f.workflow.id, status: 'published' }).update({ status: 'retired' });
    await t('workflow_versions').where({ id: f.draftId }).update({ status: 'published', version_no: n, change_note: req.body?.changeNote ?? null, published_by: req.user!.id, published_at: new Date() });
  });
  await logAction(req.user, { action: 'workflow.publish', details: { id: f.workflow.id, version: n } });
  res.json({ version: n });
}));
workflowsRouter.delete('/workflows/:id/draft', requireAdmin, ah(async (req, res) => {
  const f = await full(Number(req.params.id));
  if (!f.draftId) throw new HttpError(404, 'No draft');
  if (!f.publishedVersion) throw new HttpError(400, 'The workflow has never been published; archive it instead.');
  await db('workflow_versions').where({ id: f.draftId }).delete();
  await logAction(req.user, { action: 'workflow.discardDraft', details: { id: f.workflow.id } });
  res.json({ ok: true });
}));
workflowsRouter.post('/workflows/:id/archive', requireAdmin, ah(async (req, res) => {
  const archived = req.body?.archived !== false;
  await db('workflows').where({ id: Number(req.params.id) }).update({ archived });
  await logAction(req.user, { action: archived ? 'workflow.archive' : 'workflow.restore', details: { id: req.params.id } });
  res.json({ ok: true });
}));
workflowsRouter.post('/workflows/:id/copy', requireAdmin, ah(async (req, res) => {
  const f = await full(Number(req.params.id));
  const d = doc(f);
  const id = await create(req.user, { ...d, key: String(req.body?.key || `${d.key}-copy`), name: String(req.body?.name || `${d.name} (copy)`) }, 'draft', `Copied from ${d.key}`);
  await logAction(req.user, { action: 'workflow.copy', details: { from: f.workflow.id, id } });
  res.json({ id });
}));

workflowsRouter.post('/workflows/validate', ah(async (req, res) => { res.json({ issues: await validateDefinition(req.body?.definition) }); }));

/** XML export / import (requirement 6). */
workflowsRouter.get('/workflows/:id/xml', ah(async (req, res) => {
  const f = await full(Number(req.params.id));
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${f.workflow.key}.workflow.xml"`);
  res.send(toXml(doc(f)));
}));
workflowsRouter.post('/workflows/import', requireAdmin, express.text({ type: ['application/xml', 'text/xml', 'text/plain'], limit: '5mb' }), ah(async (req, res) => {
  let w: WorkflowDoc;
  try { w = fromXml(String(req.body || '')); } catch (e: any) { throw new HttpError(400, `Not a workflow XML file: ${e.message}`); }
  const existing = await db('workflows').where({ key: w.key }).first();
  if (existing) {
    // Imported as the new draft of the existing workflow.
    const issues = await validateDefinition(w.definition);
    if (issues.length) throw new HttpError(400, 'The workflow has problems', issues);
    const draft = await db('workflow_versions').where({ workflow_id: existing.id, status: 'draft' }).first();
    if (draft) await db('workflow_versions').where({ id: draft.id }).update({ definition_json: JSON.stringify(w.definition), change_note: 'Imported from XML', saved_by: req.user!.id, saved_at: new Date() });
    else await insertId('workflow_versions', { workflow_id: existing.id, version_no: null, status: 'draft', definition_json: JSON.stringify(w.definition), change_note: 'Imported from XML', saved_by: req.user!.id, saved_at: new Date() });
    await db('workflow_task_types').where({ workflow_id: existing.id }).delete();
    for (const t of [...new Set(w.taskTypes)]) await db('workflow_task_types').insert({ workflow_id: existing.id, task_type: t });
    await logAction(req.user, { action: 'workflow.import', details: { id: existing.id, key: w.key, asDraft: true } });
    return res.json({ id: existing.id, draft: true });
  }
  const id = await create(req.user, w, 'draft', 'Imported from XML');
  await logAction(req.user, { action: 'workflow.import', details: { id, key: w.key } });
  res.json({ id, draft: true });
}));

/** "Smart export": a guide an AI assistant can follow to write or change a workflow as importable XML. */
workflowsRouter.post('/workflows/ai-guide', ah(async (req, res) => {
  const id = req.body?.workflowId ? Number(req.body.workflowId) : null;
  let phmsaFields: any[] = [];
  try { phmsaFields = await phmsaFieldCatalogue(); } catch { /* PHMSA not available */ }
  const md = aiGuide({ workflow: id ? doc(await full(id)) : undefined, phmsaFields, request: req.body?.request || undefined });
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="workflow-ai-guide.md"`);
  res.send(md);
}));

/** Render an output from sample answers (or blanks) to check a template. */
workflowsRouter.post('/workflows/test-render', ah(async (req, res) => {
  const def: Definition = req.body?.definition;
  const issues = await validateDefinition(def);
  if (issues.length) throw new HttpError(400, 'The workflow has problems', issues);
  const out = (def.outputs || []).find((o) => o.id === req.body?.outputId) || (def.outputs || [])[0];
  if (!out) throw new HttpError(400, 'The workflow has no outputs');
  const job = { jobNo: req.body?.jobNo || '26-0000', description: 'Sample job', customerName: 'Sample Customer', corporationName: '' };
  const ops: string[] = Array.isArray(req.body?.operatorIds) ? req.body.operatorIds.map(String) : [];
  let phmsa: Record<string, any> = {};
  if (ops.length) try { phmsa = await phmsaValues(def, ops); } catch { /* ignore */ }
  const answers = { ...(await initialAnswers(def, { job, phmsa })), ...(req.body?.answers || {}) };
  const [o] = await renderOutputs({ ...def, outputs: [out] }, { answers, job, phmsa, worksheet: { title: def.title } }, 'RCPortal test render');
  sendFile(res, o.fileName, o.data, o.contentType);
}));
