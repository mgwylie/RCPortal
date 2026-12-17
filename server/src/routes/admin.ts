import { Router } from 'express';
import express from 'express';
import crypto from 'node:crypto';
import { db, json } from '../db/knex.js';
import { config, productionProblems } from '../config.js';
import { ah, HttpError } from '../errors.js';
import { logAction } from '../log.js';
import { requireAdmin } from './guards.js';
import { allSettings, setSetting, SETTINGS, SettingName } from '../settings.js';
import { lastSync, syncNavision, clearContactCache } from '../nav/sync.js';
import { nav } from '../nav/navision.js';
import { handleScanEvents, pollScanResults } from '../storage/scan.js';
import { runTicklers } from '../services/ticklers.js';
import { cdAvailable } from '../phmsa/bridge.js';

/** RCPortal administration (the PHMSA data routes under /api/admin/phmsa are CrawfishDimple's – routes/phmsa.ts). */
export const adminRouter = Router();
adminRouter.use(requireAdmin);

adminRouter.get('/status', ah(async (_req, res) => {
  const counts = async (t: string) => Number((await db(t).count({ n: '*' }).first())?.n || 0);
  res.json({
    environment: config.environment, build: config.build, authMode: config.authMode, problems: config.environment === 'production' ? productionProblems() : [],
    modes: { nav: config.nav.mode, sharePoint: config.sharePointMode, storage: config.storage.kind, scan: config.scanMode, mail: config.mail.provider, phmsaInstalled: cdAvailable() },
    lastNavSync: await lastSync(),
    counts: { jobs: await counts('nav_jobs'), activities: await counts('activities'), worksheets: await counts('worksheets'), users: await counts('users'), pendingUploads: Number((await db('staged_uploads').where({ status: 'pending' }).count({ n: '*' }).first())?.n || 0) },
  });
}));

// ------------------------------------------------------------------ settings
adminRouter.get('/settings', ah(async (_req, res) => res.json(await allSettings())));
adminRouter.put('/settings', ah(async (req, res) => {
  const b = req.body || {};
  for (const [name, value] of Object.entries(b)) {
    if (!(name in SETTINGS)) throw new HttpError(400, `Unknown setting ${name}`);
    const v = value === null ? null : String(value).trim();
    if (name === 'clientDataSubfolder' && v && /[\\:*?"<>|#%]|^\.|\.\.|^\/|\/$/.test(v)) throw new HttpError(400, 'The subfolder name contains characters SharePoint does not allow');
    if (name === 'defaultDueDays' && v && !(Number(v) >= 1 && Number(v) <= 365)) throw new HttpError(400, 'Days to respond must be 1 – 365');
    await setSetting(name as SettingName, v || null, req.user!.id);
  }
  await logAction(req.user, { action: 'admin.settings', details: b });
  res.json(await allSettings());
}));

// ------------------------------------------------------------------ users
adminRouter.get('/users', ah(async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const rows = await db('users').modify((x) => { if (q) x.where('email', 'like', `%${q}%`).orWhere('display_name', 'like', `%${q}%`); }).modify((x) => { if (req.query.kind) x.where({ kind: String(req.query.kind) }); }).orderBy('email').limit(1000);
  res.json(rows.map((u: any) => ({ id: u.id, email: u.email, name: u.display_name, kind: u.kind, resourceNo: u.nav_resource_no, isAdmin: !!u.is_admin, isActive: !!u.is_active, createdAt: u.created_at, lastLoginAt: u.last_login_at })));
}));
adminRouter.put('/users/:id', ah(async (req, res) => {
  const u = await db('users').where({ id: Number(req.params.id) }).first();
  if (!u) throw new HttpError(404, 'User not found');
  const b = req.body || {};
  const upd: any = {};
  if (b.isAdmin !== undefined) { if (u.kind !== 'rcp' && b.isAdmin) throw new HttpError(400, 'Only RCP users can be administrators'); upd.is_admin = !!b.isAdmin; }
  if (b.isActive !== undefined) upd.is_active = !!b.isActive;
  // Link an RCP user to their Navision resource when their sign-in address is not their Navision User ID (an alias) –
  // RCPTime2026's Users.ResourceNo; the sign-in lookup then falls back to it (nav.resourceFor).
  if (b.resourceNo !== undefined) {
    if (u.kind !== 'rcp') throw new HttpError(400, 'Only RCP users have a Navision resource');
    const no = String(b.resourceNo || '').trim();
    if (no) {
      const r = await nav.resourceFor('', no);
      if (!r) throw new HttpError(400, `Navision has no resource ${no}`);
      upd.nav_resource_no = r.resourceNo;
    } else upd.nav_resource_no = null;
  }
  if (u.id === req.user!.id && (upd.is_admin === false || upd.is_active === false)) throw new HttpError(400, 'You cannot remove your own administrator access');
  await db('users').where({ id: u.id }).update(upd);
  await logAction(req.user, { action: 'admin.user', details: { userId: u.id, email: u.email, ...b } });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ Navision
adminRouter.post('/nav/sync', ah(async (req, res) => {
  clearContactCache();
  const r = await syncNavision(req.user!.id);
  await logAction(req.user, { action: 'admin.navSync', details: r });
  res.json(r);
}));
adminRouter.get('/nav/runs', ah(async (_req, res) => res.json(await db('nav_sync_runs').orderBy('id', 'desc').limit(30))));

// ------------------------------------------------------------------ logs
adminRouter.get('/log', ah(async (req, res) => {
  const q = db('activity_log').orderBy('id', 'desc').limit(Math.min(Number(req.query.limit) || 500, 5000));
  if (req.query.jobNo) q.where({ job_no: String(req.query.jobNo) });
  if (req.query.email) q.where('user_email', 'like', `%${String(req.query.email).toLowerCase()}%`);
  if (req.query.action) q.where('action', 'like', `${String(req.query.action)}%`);
  if (req.query.from) q.where('at', '>=', new Date(String(req.query.from)));
  if (req.query.to) q.where('at', '<', new Date(new Date(String(req.query.to)).getTime() + 86_400_000));
  res.json((await q).map((r: any) => ({ ...r, details: json.parse(r.details, null), client_visible: !!r.client_visible })));
}));
adminRouter.get('/email-log', ah(async (req, res) => {
  const rows = await db('email_log').orderBy('id', 'desc').limit(Math.min(Number(req.query.limit) || 300, 3000)).modify((q) => { if (req.query.jobNo) q.where({ job_no: String(req.query.jobNo) }); });
  res.json(rows.map((r: any) => ({ ...r, to: json.parse(r.to_json, []), to_json: undefined })));
}));
adminRouter.get('/email-log/:id', ah(async (req, res) => {
  const r = await db('email_log').where({ id: Number(req.params.id) }).first();
  if (!r) throw new HttpError(404, 'Not found');
  res.json({ ...r, to: json.parse(r.to_json, []) });
}));

// ------------------------------------------------------------------ background work on demand
adminRouter.post('/run/ticklers', ah(async (req, res) => { const r = await runTicklers(); await logAction(req.user, { action: 'admin.runTicklers' }); res.json(r ?? { ok: true }); }));
adminRouter.post('/run/scan-poll', ah(async (req, res) => { await pollScanResults(); res.json({ ok: true }); }));
adminRouter.get('/staged', ah(async (req, res) => {
  res.json(await db('staged_uploads').modify((q) => { if (req.query.all !== '1') q.where({ status: 'pending' }); }).orderBy('uploaded_at', 'desc').limit(500));
}));

/**
 * Defender for Storage malware-scan results through Event Grid (webhook). The key in the query string is the shared
 * secret configured on the Event Grid subscription. The portal also polls blob index tags, so this is optional.
 */
export const hooksRouter = Router();
hooksRouter.post('/malware-scan', express.json({ type: ['application/json', 'application/cloudevents+json'], limit: '1mb' }), ah(async (req, res) => {
  const key = String(req.query.key || '');
  const want = config.scanWebhookKey;
  if (!want || key.length !== want.length || !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(want))) throw new HttpError(401, 'Not authorised');
  const r = await handleScanEvents(Array.isArray(req.body) ? req.body : [req.body]);
  if (r.validationResponse) return res.json({ validationResponse: r.validationResponse });
  res.json({ ok: true });
}));
