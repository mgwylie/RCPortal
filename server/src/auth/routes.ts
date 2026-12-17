import { Router, Request } from 'express';
import crypto from 'node:crypto';
import * as msal from '@azure/msal-node';
import { config, isRcpEmail } from '../config.js';
import { db, insertId } from '../db/knex.js';
import { ah, HttpError } from '../errors.js';
import { logAction } from '../log.js';
import { EXTERNAL_SCOPES, msalClient, RCP_SCOPES } from '../graph/userToken.js';
import { hasClientAccess, upsertUser } from './users.js';
import { esc, sendAutomated } from '../services/mail.js';

/**
 * Sign-in (requirement 9):
 *   RCP users     Microsoft sign-in in RCP's tenant (also grants the delegated SharePoint and Mail.Send access used
 *                 while they work).
 *   Clients       (1) Microsoft sign-in with their own work account, or (2) a one-time sign-in link e-mailed to an
 *                 address on a job's contact list with portal access on.
 *   Development   AUTH_MODE=dev: e-mail only (refused in production).
 */
export const authRouter = Router();
const hash = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
const safeReturn = (r: unknown) => (typeof r === 'string' && /^\/(?!\/)[\w\-./?=&%#]*$/.test(r) ? r : '/');
const redirectUri = () => `${config.baseUrl}/auth/callback`;

function regenerate(req: Request): Promise<void> {
  return new Promise((resolve, reject) => req.session.regenerate((e) => (e ? reject(e) : resolve())));
}

async function startSession(req: Request, user: any, extra: Record<string, unknown> = {}) {
  await regenerate(req);
  const s: any = req.session;
  s.userId = user.id;
  s.mode = user.kind === 'external' ? 'client' : 'rcp';
  s.canClientMode = user.kind === 'external' ? true : await hasClientAccess(user.email).catch(() => false);
  Object.assign(s, extra);
}

// ------------------------------------------------------------ Microsoft sign-in
authRouter.get('/login', ah(async (req, res) => {
  if (config.authMode !== 'entra') return res.redirect(`/login?returnTo=${encodeURIComponent(safeReturn(req.query.returnTo))}`);
  const external = req.query.as === 'client';
  const pkce = await new msal.CryptoProvider().generatePkceCodes();
  const state = crypto.randomBytes(16).toString('hex');
  const s: any = req.session;
  s.login = { state, verifier: pkce.verifier, external, returnTo: safeReturn(req.query.returnTo) };
  const url = await msalClient(external ? config.entra.externalAuthority : config.entra.rcpTenantId).getAuthCodeUrl({
    scopes: external ? EXTERNAL_SCOPES : RCP_SCOPES, redirectUri: redirectUri(), codeChallenge: pkce.challenge, codeChallengeMethod: 'S256', state,
    prompt: 'select_account', loginHint: typeof req.query.hint === 'string' ? req.query.hint : undefined,
  });
  res.redirect(url);
}));

authRouter.get('/callback', ah(async (req, res) => {
  const s: any = req.session;
  const login = s.login;
  if (!login || req.query.state !== login.state) throw new HttpError(400, 'The sign-in expired or was started in another window. Please sign in again.');
  if (req.query.error) throw new HttpError(401, `Microsoft sign-in failed: ${String(req.query.error_description || req.query.error)}`);
  const authority = login.external ? config.entra.externalAuthority : config.entra.rcpTenantId;
  // exchange the code in a fresh session (session fixation) – the token cache is written into the new session
  await regenerate(req);
  const fresh: any = req.session;
  const client = msalClient(authority, fresh);
  const r = await client.acquireTokenByCode({ code: String(req.query.code || ''), scopes: login.external ? EXTERNAL_SCOPES : RCP_SCOPES, redirectUri: redirectUri(), codeVerifier: login.verifier });
  const claims: any = r.idTokenClaims || {};
  const email = String(claims.email || claims.preferred_username || r.account?.username || '').toLowerCase();
  const tid = String(claims.tid || '').toLowerCase();
  if (!email) throw new HttpError(401, 'Microsoft did not return an e-mail address for this account.');
  const rcp = isRcpEmail(email);
  // An RCP address is accepted only from RCP's own tenant (another tenant could put any e-mail on an account).
  if (rcp && tid !== config.entra.rcpTenantId) throw new HttpError(403, 'RCP accounts must sign in with RCP\'s Microsoft account.');
  if (!rcp && !(await hasClientAccess(email))) {
    await logAction({ email, mode: 'system' } as any, { action: 'auth.denied', details: { reason: 'not a job contact with portal access', via: 'microsoft' } });
    throw new HttpError(403, 'This account does not have access to the RCP client portal. Ask your RCP project manager to give you access.');
  }
  const user = await upsertUser(email, String(claims.name || ''), { oid: claims.oid, tid });
  if (!user.is_active) throw new HttpError(403, 'This account is deactivated.');
  await startSession(req, user, rcp && !login.external ? { msalAccountId: r.account?.homeAccountId, msalCache: fresh.msalCache } : {});
  await logAction({ id: user.id, email, mode: rcp ? 'rcp' : 'client' } as any, { action: 'auth.signIn', details: { via: 'microsoft', tenant: tid } });
  res.redirect(login.returnTo || '/');
}));

// ------------------------------------------------------------ one-time sign-in link (clients)
authRouter.post('/magic', ah(async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const msg = { ok: true, message: 'If this address has access to the RCP client portal, a sign-in link is on its way. It works once and expires in ' + config.linkLifetime.magicMinutes + ' minutes.' };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Enter a valid e-mail address.');
  if (isRcpEmail(email)) throw new HttpError(400, 'RCP employees sign in with their RCP Microsoft account.');
  if (!(await hasClientAccess(email))) {
    await logAction({ email, mode: 'system' } as any, { action: 'auth.magicLinkRefused', details: { reason: 'no portal access' } });
    return res.json(msg); // same answer: no address enumeration
  }
  const token = crypto.randomBytes(32).toString('base64url');
  await insertId('magic_links', { token_hash: hash(token), email, return_to: safeReturn(req.body?.returnTo), expires_at: new Date(Date.now() + config.linkLifetime.magicMinutes * 60_000), created_at: new Date() });
  const link = `${config.baseUrl}/auth/magic/${token}`;
  await sendAutomated({ to: [email], subject: 'Your RCP client portal sign-in link', html: `<p>Use this link to sign in to the RCP client portal:</p><p><a href="${esc(link)}">Sign in to the RCP client portal</a></p><p>The link works once and expires in ${config.linkLifetime.magicMinutes} minutes. If you did not ask for it, ignore this e-mail.</p>` });
  await logAction({ email, mode: 'system' } as any, { action: 'auth.magicLinkSent' });
  res.json(msg);
}));

authRouter.get('/magic/:token', ah(async (req, res) => {
  const row = await db('magic_links').where({ token_hash: hash(String(req.params.token)) }).first();
  if (!row || row.used_at || new Date(row.expires_at) < new Date()) return res.redirect('/login?expired=1');
  // single use, even when two requests race
  const n = await db('magic_links').where({ id: row.id }).whereNull('used_at').update({ used_at: new Date() });
  if (!n) return res.redirect('/login?expired=1');
  if (!(await hasClientAccess(row.email))) return res.redirect('/login?noaccess=1');
  const user = await upsertUser(row.email, '');
  if (!user.is_active) return res.redirect('/login?noaccess=1');
  await startSession(req, user);
  await logAction({ id: user.id, email: user.email, mode: 'client' } as any, { action: 'auth.signIn', details: { via: 'link' } });
  res.redirect(row.return_to || '/');
}));

// ------------------------------------------------------------ development sign-in
authRouter.post('/dev-login', ah(async (req, res) => {
  if (config.authMode !== 'dev' || config.nodeEnv === 'production') throw new HttpError(404, 'Not found');
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!email.includes('@')) throw new HttpError(400, 'Enter an e-mail address');
  if (!isRcpEmail(email) && !(await hasClientAccess(email))) throw new HttpError(403, 'This address is not a job contact with portal access.');
  const user = await upsertUser(email, String(req.body?.name || ''));
  await startSession(req, user);
  await logAction({ id: user.id, email, mode: user.kind === 'rcp' ? 'rcp' : 'client' } as any, { action: 'auth.signIn', details: { via: 'dev' } });
  res.json({ ok: true });
}));

authRouter.post('/logout', ah(async (req, res) => {
  if (req.user) await logAction(req.user, { action: 'auth.signOut' });
  await new Promise<void>((r) => req.session.destroy(() => r()));
  res.json({ ok: true });
}));

// ------------------------------------------------------------ RCP mode / client mode (requirement 8)
authRouter.post('/mode', ah(async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Sign in required');
  const mode = req.body?.mode === 'client' ? 'client' : 'rcp';
  if (req.user.kind !== 'rcp') throw new HttpError(400, 'Only RCP users switch modes.');
  const s: any = req.session;
  if (mode === 'client') {
    s.canClientMode = await hasClientAccess(req.user.email);
    if (!s.canClientMode) throw new HttpError(403, 'You are not a client contact with portal access on any job.');
  }
  s.mode = mode;
  await logAction(req.user, { action: 'auth.switchMode', details: { mode } });
  res.json({ mode });
}));

// ------------------------------------------------------------ administrator emulation (support)
authRouter.post('/impersonate', ah(async (req, res) => {
  const real = req.user?.impersonatedBy ? null : req.user;
  if (!real?.isAdmin) throw new HttpError(403, 'Administrator access required');
  const target = await db('users').where({ id: Number(req.body?.userId) }).first();
  if (!target || !target.is_active) throw new HttpError(404, 'User not found');
  const s: any = req.session;
  s.impersonatorId = real.id; s.userId = target.id;
  s.mode = target.kind === 'external' ? 'client' : 'rcp';
  s.canClientMode = target.kind === 'external' ? true : await hasClientAccess(target.email).catch(() => false);
  await logAction(real, { action: 'auth.impersonate', details: { target: target.email } });
  res.json({ ok: true });
}));
authRouter.post('/stop-impersonation', ah(async (req, res) => {
  const s: any = req.session;
  if (!s.impersonatorId) return res.json({ ok: true });
  s.userId = s.impersonatorId; s.impersonatorId = undefined; s.mode = 'rcp';
  await logAction(req.user, { action: 'auth.stopImpersonation' });
  res.json({ ok: true });
}));
