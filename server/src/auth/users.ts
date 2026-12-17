import type { Request, Response, NextFunction } from 'express';
import { db, insertId } from '../db/knex.js';
import { config, isRcpEmail } from '../config.js';
import { nav } from '../nav/navision.js';
import { clientJobs } from '../access.js';
import type { PortalUser } from '../types.js';

/** Creates or updates the user row at sign-in. RCP users are linked to their Navision resource as in RCPTime2026. */
export async function upsertUser(email: string, name: string, ids: { oid?: string; tid?: string } = {}) {
  const e = email.toLowerCase();
  const kind = isRcpEmail(e) ? 'rcp' : 'external';
  const existing = await db('users').where({ email: e }).first();
  let resourceNo: string | null = null;
  if (kind === 'rcp') {
    // RCPTime2026's rule (navPermissions.fetchResourceInfo): User ID RCPINC\<e-mail name>, else the linked resource.
    try { resourceNo = (await nav.resourceFor(e, existing?.nav_resource_no))?.resourceNo ?? null; } catch (err: any) { console.error('[auth] Navision resource lookup failed', err?.message); }
  }
  const row: any = { display_name: name || existing?.display_name || e, kind, last_login_at: new Date() };
  if (ids.oid) row.entra_oid = ids.oid;
  if (ids.tid) row.entra_tid = ids.tid;
  if (resourceNo || kind === 'rcp') row.nav_resource_no = resourceNo ?? existing?.nav_resource_no ?? null;
  if (config.bootstrapAdmins.includes(e) && kind === 'rcp') row.is_admin = true;
  if (existing) { await db('users').where({ id: existing.id }).update(row); return { ...existing, ...row }; }
  const id = await insertId('users', { email: e, created_at: new Date(), is_active: true, is_admin: !!row.is_admin, ...row });
  return db('users').where({ id }).first();
}

/** Whether a person may sign in as a client: on at least one job's contact list with portal access on. */
export async function hasClientAccess(email: string) { return (await clientJobs(email)).length > 0; }

/** Builds req.user from the session on every request (deactivation and admin changes apply at once). */
export async function loadUser(req: Request, _res: Response, next: NextFunction) {
  const s: any = req.session;
  if (!s?.userId) return next();
  const u = await db('users').where({ id: s.userId }).first();
  if (!u || !u.is_active) { s.userId = undefined; return next(); }
  let real: any = null;
  if (s.impersonatorId) {
    real = await db('users').where({ id: s.impersonatorId }).first();
    if (!real?.is_admin || !real.is_active) { s.userId = s.impersonatorId; s.impersonatorId = undefined; return next(); }
  }
  const canClientMode = u.kind === 'external' ? true : !!s.canClientMode;
  const mode = u.kind === 'external' ? 'client' : (s.mode === 'client' && canClientMode ? 'client' : 'rcp');
  const user: PortalUser = { id: u.id, email: u.email, name: u.display_name || u.email, kind: u.kind, mode, isAdmin: !!u.is_admin && u.kind === 'rcp', resourceNo: u.nav_resource_no || null, canClientMode };
  if (real) user.impersonatedBy = { id: real.id, email: real.email };
  req.user = user;
  next();
}
