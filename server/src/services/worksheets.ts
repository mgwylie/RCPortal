import crypto from 'node:crypto';
import { db, insertId, json } from '../db/knex.js';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { logAction } from '../log.js';
import { Definition, Item } from '../workflows/definition.js';
import { initialAnswers, missingRequired, renderOutputs, validateDefinition, Ctx } from '../workflows/engine.js';
import { phmsaValues } from '../phmsa/values.js';
import { createActivity } from './activities.js';
import { getSetting } from '../settings.js';
import { esc, sendAsUser, sendAutomated } from './mail.js';
import { GraphAuth } from '../graph/userToken.js';
import { saveToJob } from './files.js';
import { jobContacts } from '../nav/sync.js';
import { startTickler, stopTicklers, notifyRcp } from './ticklers.js';
import type { PortalUser } from '../types.js';

const hash = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
export const OPEN_FOR_CLIENT = ['sent', 'in_progress', 'returned'];

export async function jobCtx(jobNo: string) {
  const j = await db('nav_jobs').where({ job_no: jobNo }).first();
  return { jobNo, description: j?.description ?? '', customerName: j?.customer_name ?? '', corporationName: j?.corporation_name ?? '' };
}
export async function operatorIds(jobNo: string) { return (await db('job_operator_ids').where({ job_no: jobNo }).select('phmsa_operator_id')).map((r: any) => String(r.phmsa_operator_id)); }

/** A new worksheet (draft) from a published workflow version – a copy the RCP user can edit before sending (req. 23). */
export async function createFromWorkflow(user: PortalUser, p: { jobNo: string; workflowId: number; taskNo?: string | null; title?: string; rcpOnly?: boolean }) {
  const v = await db('workflow_versions').where({ workflow_id: p.workflowId, status: 'published' }).orderBy('version_no', 'desc').first();
  if (!v) throw new HttpError(400, 'The workflow has no published version.');
  const def = json.parse<Definition>(v.definition_json, null as any);
  let phmsa: Record<string, any> = {};
  try { phmsa = await phmsaValues(def, await operatorIds(p.jobNo)); } catch (e: any) { console.error('[worksheet] PHMSA prefill failed', e?.message); }
  const job = await jobCtx(p.jobNo);
  const answers = await initialAnswers(def, { job, phmsa });
  const title = (p.title || def.title).slice(0, 300);
  const activityId = await createActivity(user, { jobNo: p.jobNo, taskNo: p.taskNo, type: def.activityType, title, body: def.description ?? null, rcpOnly: p.rcpOnly, status: 'draft', workflowVersionId: v.id });
  const id = await insertId('worksheets', { activity_id: activityId, workflow_version_id: v.id, title, definition_json: JSON.stringify(def), responses_json: JSON.stringify(answers), prefill_json: JSON.stringify(phmsa), status: 'draft', updated_at: new Date() });
  await logAction(user, { action: 'worksheet.create', jobNo: p.jobNo, activityId, details: { worksheetId: id, workflowVersionId: v.id, prefilled: Object.keys(phmsa).length } });
  return { worksheetId: id, activityId };
}

export async function updateDefinition(user: PortalUser, ws: any, def: Definition) {
  if (!['draft', 'returned'].includes(ws.status)) throw new HttpError(409, 'The worksheet can be edited before it is sent (or after it is returned).');
  const issues = await validateDefinition(def);
  if (issues.length) throw new HttpError(400, 'The worksheet has problems', issues);
  await db('worksheets').where({ id: ws.id }).update({ definition_json: JSON.stringify(def), title: def.title.slice(0, 300), updated_at: new Date() });
  await db('activities').where({ id: ws.activity_id }).update({ title: def.title.slice(0, 300), updated_at: new Date() });
  await logAction(user, { action: 'worksheet.edit', activityId: ws.activity_id, details: { worksheetId: ws.id } });
}

/** Strips RCP-only items for client views. */
export function clientDefinition(def: Definition): Definition {
  return { ...def, sections: def.sections.map((s) => ({ ...s, items: s.items.filter((i) => !i.rcpOnly) })).filter((s) => s.items.length) };
}
export function clientAnswers(def: Definition, answers: Record<string, any>) {
  const rcp = new Set(def.sections.flatMap((s) => s.items.filter((i) => i.rcpOnly).map((i) => i.id)));
  return Object.fromEntries(Object.entries(answers || {}).filter(([k]) => !rcp.has(k)));
}

/** Saves answers. Clients cannot change RCP-only items or file items (files arrive through uploads). */
export async function saveAnswers(actor: { email: string; mode: string } & Partial<PortalUser>, ws: any, incoming: Record<string, any>, asClient: boolean) {
  if (asClient && !OPEN_FOR_CLIENT.includes(ws.status)) throw new HttpError(409, 'This worksheet is not open for answers.');
  if (!asClient && ['approved'].includes(ws.status)) throw new HttpError(409, 'The worksheet is approved.');
  const def = json.parse<Definition>(ws.definition_json, null as any);
  const items = new Map<string, Item>(def.sections.flatMap((s) => s.items.map((i) => [i.id, i] as const)));
  const answers = json.parse<Record<string, any>>(ws.responses_json, {});
  for (const [k, v] of Object.entries(incoming || {})) {
    const it = items.get(k);
    if (!it || it.type === 'info' || it.type === 'file') continue;
    if (asClient && it.rcpOnly) continue;
    answers[k] = sanitize(it, v);
  }
  const status = asClient && ws.status === 'sent' ? 'in_progress' : ws.status;
  await db('worksheets').where({ id: ws.id }).update({ responses_json: JSON.stringify(answers), status, updated_at: new Date() });
  return answers;
}

function sanitize(it: Item, v: any): any {
  if (v === null || v === undefined || v === '') return null;
  switch (it.type) {
    case 'number': case 'currency': { const n = Number(v); return Number.isFinite(n) ? n : null; }
    case 'yesno': return v === true || v === 'true' || v === 'yes' ? true : v === false || v === 'false' || v === 'no' ? false : null;
    case 'multiselect': return (Array.isArray(v) ? v : [v]).map(String).filter((x) => it.options?.some((o) => o.value === x));
    case 'select': return it.options?.some((o) => o.value === String(v)) ? String(v) : null;
    case 'table': return (Array.isArray(v) ? v : []).slice(0, it.maxRows || 500).map((r: any) => Object.fromEntries((it.columns || []).map((c) => [c.id, c.type === 'number' ? (r?.[c.id] === '' || r?.[c.id] == null || !Number.isFinite(Number(r[c.id])) ? null : Number(r[c.id])) : r?.[c.id] == null ? null : String(r[c.id]).slice(0, 4000)])));
    default: return String(v).slice(0, 20000);
  }
}

// ------------------------------------------------------------------ links (requirement 10)
export async function createLink(userId: number | null, worksheetId: number, email: string | null) {
  const token = crypto.randomBytes(32).toString('base64url');
  await insertId('worksheet_links', { worksheet_id: worksheetId, token_hash: hash(token), email: email?.toLowerCase() ?? null, expires_at: new Date(Date.now() + config.linkLifetime.worksheetDays * 86_400_000), created_by: userId, created_at: new Date() });
  return { token, url: `${config.baseUrl}/w/${token}` };
}
/** The worksheet behind a unique link – only while it has not been submitted (requirement 10). */
export async function worksheetByToken(token: string) {
  const l = await db('worksheet_links').where({ token_hash: hash(String(token || '')) }).first();
  if (!l || l.revoked || new Date(l.expires_at) < new Date()) throw new HttpError(404, 'This link is not valid or has expired. Ask your RCP contact for a new one.');
  const ws = await db('worksheets').where({ id: l.worksheet_id }).first();
  if (!ws || !OPEN_FOR_CLIENT.includes(ws.status)) throw new HttpError(410, 'This worksheet has been submitted. Thank you – the link no longer opens it.');
  const a = await db('activities').where({ id: ws.activity_id }).first();
  if (!a || a.status === 'cancelled') throw new HttpError(404, 'This link is not valid.');
  await db('worksheet_links').where({ id: l.id }).update({ last_used_at: new Date() });
  return { link: l, worksheet: ws, activity: a };
}

// ------------------------------------------------------------------ send / submit / return / approve
export async function send(auth: GraphAuth, user: PortalUser, ws: any, p: { contactNos: string[]; extraEmails?: string[]; message?: string; dueDate?: string | null; uniqueLinks?: boolean; tickler?: boolean }) {
  if (!['draft', 'returned'].includes(ws.status)) throw new HttpError(409, 'The worksheet has already been sent.');
  const a = await db('activities').where({ id: ws.activity_id }).first();
  if (a.rcp_only) throw new HttpError(400, 'An RCP-only activity cannot be sent to the client.');
  const def = json.parse<Definition>(ws.definition_json, null as any);
  const contacts = await jobContacts(a.job_no, true);
  const chosen = contacts.filter((c) => p.contactNos.includes(c.contactNo) && c.email);
  type R = { email: string; name: string; contactNo: string | null };
  const byEmail = new Map<string, R>();
  for (const c of chosen) byEmail.set(c.email.toLowerCase(), { email: c.email.toLowerCase(), name: c.name, contactNo: c.contactNo });
  for (const e of (p.extraEmails || []).map((x) => String(x).trim().toLowerCase()).filter((x) => /^[^@\s]+@[^@\s]+$/.test(x))) if (!byEmail.has(e)) byEmail.set(e, { email: e, name: e, contactNo: null });
  const recipients = [...byEmail.values()];
  if (!recipients.length) throw new HttpError(400, 'Choose at least one recipient with an e-mail address.');
  const extra = recipients.filter((r) => !r.contactNo);
  if (extra.length && !p.uniqueLinks) throw new HttpError(400, 'Recipients who are not job contacts can only receive a unique link.');
  const dueDays = def.dueDays ?? Number(await getSetting('defaultDueDays'));
  const due = p.dueDate || new Date(Date.now() + dueDays * 86_400_000).toISOString().slice(0, 10);
  const job = await jobCtx(a.job_no);
  const instructions = def.instructions ? `<div>${esc(def.instructions).replace(/\n/g, '<br>')}</div>` : '';
  for (const r of recipients) {
    const link = p.uniqueLinks ? (await createLink(user.id, ws.id, r.email)).url : `${config.baseUrl}/jobs/${encodeURIComponent(a.job_no)}/activities/${a.id}`;
    await sendAsUser(auth, {
      to: [r.email], subject: `${ws.title} – ${job.customerName || job.jobNo}`, jobNo: a.job_no, activityId: a.id,
      html: `<p>${esc(r.name)},</p>${p.message ? `<p>${esc(p.message).replace(/\n/g, '<br>')}</p>` : ''}<p>${esc(user.name)} at RCP has sent you <b>${esc(ws.title)}</b> for job ${esc(job.jobNo)} (${esc(job.description)}). Please respond by <b>${esc(due)}</b>.</p>${instructions}<p><a href="${esc(link)}">Open the worksheet</a></p>${p.uniqueLinks ? '<p style="font-size:12px;color:#666">This link opens only this worksheet and stops working once it is submitted.</p>' : ''}`,
    });
  }
  await db('worksheets').where({ id: ws.id }).update({ status: 'sent', recipients_json: JSON.stringify(recipients), message: p.message ?? null, sent_by: user.id, sent_at: new Date(), due_date: due, return_note: null, updated_at: new Date() });
  await db('activities').where({ id: a.id }).update({ status: 'awaiting_client', due_date: due, updated_at: new Date() });
  if (p.tickler !== false && def.tickler) await startTickler(a.id, ws.id, def.tickler, recipients.map((r) => r.email), user.id);
  await logAction(user, { action: 'worksheet.send', jobNo: a.job_no, activityId: a.id, clientVisible: true, details: { worksheetId: ws.id, recipients: recipients.map((r) => r.email), due, uniqueLinks: !!p.uniqueLinks } });
}

export async function submit(actor: { id?: number; email: string; mode: string }, ws: any) {
  if (!OPEN_FOR_CLIENT.includes(ws.status)) throw new HttpError(409, 'This worksheet is not open for answers.');
  const def = json.parse<Definition>(ws.definition_json, null as any);
  const a = await db('activities').where({ id: ws.activity_id }).first();
  const ctx: Ctx = { answers: json.parse(ws.responses_json, {}), job: await jobCtx(a.job_no), phmsa: json.parse(ws.prefill_json, {}) };
  const missing = await missingRequired(def, ctx);
  if (missing.length) throw new HttpError(400, `Please answer: ${missing.slice(0, 10).join('; ')}${missing.length > 10 ? ' …' : ''}`, { missing });
  await db('worksheets').where({ id: ws.id }).update({ status: 'submitted', submitted_at: new Date(), submitted_by_email: actor.email, updated_at: new Date() });
  await db('activities').where({ id: a.id }).update({ status: 'received', updated_at: new Date() });
  await stopTicklers(a.id, 'submitted');
  await logAction(actor as any, { action: 'worksheet.submit', jobNo: a.job_no, activityId: a.id, clientVisible: true, details: { worksheetId: ws.id } });
  await notifyRcp(a, `${actor.email} submitted "${ws.title}" (job ${a.job_no})`, true);
}

export async function returnToClient(auth: GraphAuth, user: PortalUser, ws: any, note: string) {
  if (ws.status !== 'submitted') throw new HttpError(409, 'Only a submitted worksheet can be returned.');
  const a = await db('activities').where({ id: ws.activity_id }).first();
  await db('worksheets').where({ id: ws.id }).update({ status: 'returned', return_note: note || null, updated_at: new Date() });
  await db('activities').where({ id: a.id }).update({ status: 'returned', updated_at: new Date() });
  const recipients: any[] = json.parse(ws.recipients_json, []);
  if (recipients.length) {
    await sendAsUser(auth, { to: recipients.map((r) => r.email), subject: `Please update: ${ws.title}`, jobNo: a.job_no, activityId: a.id,
      html: `<p>${esc(user.name)} at RCP has returned <b>${esc(ws.title)}</b> for changes.</p>${note ? `<p>${esc(note).replace(/\n/g, '<br>')}</p>` : ''}<p><a href="${esc(`${config.baseUrl}/jobs/${encodeURIComponent(a.job_no)}/activities/${a.id}`)}">Open the worksheet</a> (or use the link in the original e-mail).</p>` });
  }
  await logAction(user, { action: 'worksheet.return', jobNo: a.job_no, activityId: a.id, clientVisible: true, details: { worksheetId: ws.id, note } });
}

export async function approve(auth: GraphAuth, user: PortalUser, ws: any) {
  if (!['submitted', 'in_progress', 'sent'].includes(ws.status)) throw new HttpError(409, 'Only a submitted worksheet can be approved.');
  const a = await db('activities').where({ id: ws.activity_id }).first();
  const def = json.parse<Definition>(ws.definition_json, null as any);
  const v = ws.workflow_version_id ? await db('workflow_versions as v').join('workflows as w', 'w.id', 'v.workflow_id').where('v.id', ws.workflow_version_id).select('w.name', 'v.version_no').first() : null;
  const ctx: Ctx = { answers: json.parse(ws.responses_json, {}), job: await jobCtx(a.job_no), phmsa: json.parse(ws.prefill_json, {}), worksheet: { title: ws.title, sentAt: ws.sent_at, submittedAt: ws.submitted_at } };
  const outputs = await renderOutputs(def, ctx, `RCPortal · ${v ? `${v.name} v${v.version_no}` : 'worksheet'} · approved by ${user.name} ${new Date().toISOString().slice(0, 10)}`);
  const saved: string[] = [];
  for (const o of outputs.filter((x) => x.output.saveToJob)) {
    await saveToJob(auth, user, { jobNo: a.job_no, name: o.fileName, data: o.data, source: 'workflow_output', activity: a, role: 'output' });
    saved.push(o.fileName);
  }
  await db('worksheets').where({ id: ws.id }).update({ status: 'approved', approved_by: user.id, approved_at: new Date(), updated_at: new Date() });
  await db('activities').where({ id: a.id }).update({ status: 'completed', completed_by: user.id, completed_at: new Date(), updated_at: new Date() });
  await stopTicklers(a.id, 'approved');
  await logAction(user, { action: 'worksheet.approve', jobNo: a.job_no, activityId: a.id, clientVisible: true, details: { worksheetId: ws.id, outputs: saved } });
  return { outputs: saved };
}

/** Client upload into a worksheet's file item: staged (scanned, approved by RCP before posting – requirement 19). */
export async function attachUploadToAnswer(ws: any, itemId: string, staged: { id: number; name: string }) {
  const answers = json.parse<Record<string, any>>(ws.responses_json, {});
  const list = Array.isArray(answers[itemId]) ? answers[itemId] : [];
  list.push({ stagedId: staged.id, name: staged.name });
  answers[itemId] = list;
  await db('worksheets').where({ id: ws.id }).update({ responses_json: JSON.stringify(answers), status: ws.status === 'sent' ? 'in_progress' : ws.status, updated_at: new Date() });
}

export { sendAutomated };
