import * as msal from '@azure/msal-node';
import type { Request } from 'express';
import { config } from '../config.js';
import { HttpError } from '../errors.js';

/**
 * Microsoft Graph tokens.
 *
 *  - The signed-in RCP user's own delegated token (Files.ReadWrite.All, Mail.Send): SharePoint is read and written
 *    with the user's own permissions (requirement 20 – "use the user's credentials"), and e-mail is sent as the user
 *    (requirement 14). The MSAL token cache (incl. refresh token) lives in the user's server-side session (SQL
 *    session store; the cookie holds only the session id) – as RCPTime2026's services/userGraphToken.js.
 *  - The application's own token (client credentials) only for the shared mailbox of automated e-mail.
 */
export const RCP_SCOPES = ['User.Read', 'Files.ReadWrite.All', 'Mail.Send', 'offline_access'];
export const EXTERNAL_SCOPES = ['User.Read'];

export function msalClient(authority: string, session?: any) {
  return new msal.ConfidentialClientApplication({
    auth: { clientId: config.entra.clientId, clientSecret: config.entra.clientSecret, authority: `https://login.microsoftonline.com/${authority}` },
    cache: session ? {
      cachePlugin: {
        beforeCacheAccess: async (ctx: msal.TokenCacheContext) => { if (session.msalCache) ctx.tokenCache.deserialize(session.msalCache); },
        afterCacheAccess: async (ctx: msal.TokenCacheContext) => { if (ctx.cacheHasChanged) session.msalCache = ctx.tokenCache.serialize(); },
      },
    } : undefined,
  });
}

export interface GraphAuth { token(): Promise<string>; who: string }

/** A Graph token source for the signed-in RCP user (throws 428 "sign in again" when there is none). */
export function userGraph(req: Request): GraphAuth {
  return {
    who: req.user?.email || '',
    async token() {
      if (req.user?.impersonatedBy) throw new HttpError(403, 'SharePoint and e-mail are not available while emulating another user (they would use your own Microsoft access).');
      const s: any = req.session;
      if (!s?.msalAccountId || !s?.msalCache) throw new HttpError(428, 'Sign in again to use SharePoint and e-mail.', { signIn: true });
      const client = msalClient(config.entra.rcpTenantId, s);
      const account = await client.getTokenCache().getAccountByHomeId(s.msalAccountId);
      if (!account) throw new HttpError(428, 'Sign in again to use SharePoint and e-mail.', { signIn: true });
      try {
        const r = await client.acquireTokenSilent({ account, scopes: RCP_SCOPES.filter((x) => x !== 'offline_access') });
        if (!r?.accessToken) throw new Error('no token');
        return r.accessToken;
      } catch (e) {
        if (e instanceof msal.InteractionRequiredAuthError) throw new HttpError(428, 'Sign in again to use SharePoint and e-mail.', { signIn: true });
        throw e;
      }
    },
  };
}

/** A fixed token (the Outlook add-in's on-behalf-of token). */
export const fixedGraph = (token: string, who: string): GraphAuth => ({ who, token: async () => token });

let appToken: { v: string; exp: number } | null = null;
/** The application's own token (client credentials) – used only for the automated-mail shared mailbox. */
export async function appGraphToken(): Promise<string> {
  if (appToken && appToken.exp > Date.now() + 120_000) return appToken.v;
  const r = await msalClient(config.entra.rcpTenantId).acquireTokenByClientCredential({ scopes: ['https://graph.microsoft.com/.default'] });
  if (!r?.accessToken) throw new Error('Microsoft did not issue an application token');
  appToken = { v: r.accessToken, exp: r.expiresOn ? r.expiresOn.getTime() : Date.now() + 30 * 60_000 };
  return appToken.v;
}

/** Calls Microsoft Graph. */
export async function graph(auth: GraphAuth | string, pathOrUrl: string, init: RequestInit & { raw?: boolean } = {}): Promise<any> {
  const token = typeof auth === 'string' ? auth : await auth.token();
  const url = pathOrUrl.startsWith('https://') ? pathOrUrl : `https://graph.microsoft.com/v1.0${pathOrUrl}`;
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.body && !(init.body instanceof Uint8Array) && typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) } });
  if (init.raw) { if (!res.ok) throw await graphError(res); return res; }
  if (!res.ok) throw await graphError(res);
  if (res.status === 204 || res.status === 202) return null;
  const ct = res.headers.get('content-type') || '';
  return ct.includes('json') ? res.json() : Buffer.from(await res.arrayBuffer());
}

async function graphError(res: Response) {
  let msg = '';
  try { msg = ((await res.json()).error || {}).message || ''; } catch { /* not json */ }
  if (res.status === 401) return new HttpError(428, 'Sign in again to use SharePoint and e-mail.', { signIn: true });
  if (res.status === 403) return new HttpError(403, `You do not have access to this in SharePoint/Microsoft 365.${msg ? ` (${msg})` : ''}`);
  if (res.status === 404) return new HttpError(404, `Not found in SharePoint.${msg ? ` (${msg})` : ''}`);
  return new HttpError(502, `Microsoft Graph error ${res.status}${msg ? `: ${msg}` : ''}`);
}
