/**
 * Test harness: the real app on a random port with SQLite databases, Navision sample data (NAV_MODE=fake), a folder
 * as SharePoint, a folder as blob storage, the development malware scanner and logged (unsent) e-mail.
 * Environment variables are set before the application is imported.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rcportal-test-'));
Object.assign(process.env, {
  NODE_ENV: 'test', RCPORTAL_ENVIRONMENT: 'test', AUTH_MODE: 'dev', DB_CLIENT: 'sqlite', SQLITE_FILE: path.join(dir, 'rcportal.sqlite'),
  PHMSA_DB_MODE: 'owned', PHMSA_DB_CLIENT: 'sqlite', PHMSA_SQLITE_FILE: path.join(dir, 'phmsa.sqlite'), PHMSA_WEEKLY_IMPORT: 'false',
  NAV_MODE: 'fake', SHAREPOINT_MODE: 'local', SHAREPOINT_LOCAL_ROOT: path.join(dir, 'sp'), STORAGE_KIND: 'local', STORAGE_LOCAL_ROOT: path.join(dir, 'blobs'),
  SCAN_MODE: 'none', SCAN_WEBHOOK_KEY: 'test-hook-key', MAIL_PROVIDER: 'log', SCHEDULERS: 'false', BOOTSTRAP_ADMIN_EMAILS: 'admin@rcp.com',
  BASE_URL: 'http://localhost', CLIENT_DIST: path.join(dir, 'no-client'), PORT: '0',
});

export const tmp = dir;
let stopper: (() => Promise<void>) | null = null;
/** Call from the test file's top-level after(): closes the server and the database pools so the process can end. */
export async function stop() { await stopper?.(); }
let started: Promise<{ base: string; db: any; mods: any }> | null = null;

export function start() {
  if (!started) started = (async () => {
    const { installCdHook, cd } = await import('../src/phmsa/bridge.js');
    installCdHook();
    const { db } = await import('../src/db/knex.js');
    await (await import('../src/db/migrations.js')).runMigrations(db);
    await (await import('../src/workflows/seed.js')).seedWorkflows();
    const cdDb = (await cd<any>('db/knex.js')).db;
    await (await cd<any>('db/migrations.js')).runMigrations(cdDb);
    await (await import('../src/nav/sync.js')).syncNavision();
    const app = await (await import('../src/app.js')).createApp();
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    server.unref();
    stopper = async () => { server.close(); await db.destroy(); await cdDb.destroy(); };
    const port = (server.address() as any).port;
    return { base: `http://127.0.0.1:${port}`, db, mods: { cd, cdDb } };
  })();
  return started;
}

/** A browser-like client: keeps the session cookie and sends the SPA's CSRF header. */
export class Client {
  cookie = '';
  constructor(public base: string) {}
  async req(method: string, url: string, body?: unknown, opts: { raw?: boolean; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { 'X-Requested-With': 'RCPortal', ...(opts.headers || {}) };
    if (this.cookie) headers.Cookie = this.cookie;
    let payload: any;
    if (body instanceof FormData || typeof body === 'string') payload = body;
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(this.base + url, { method, headers, body: payload, redirect: 'manual' });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    if (opts.raw) return res as any;
    const text = await res.text();
    let data: any = text;
    try { data = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, data, headers: res.headers };
  }
  get(u: string) { return this.req('GET', u); }
  post(u: string, b?: unknown) { return this.req('POST', u, b ?? {}); }
  put(u: string, b?: unknown) { return this.req('PUT', u, b ?? {}); }
  patch(u: string, b?: unknown) { return this.req('PATCH', u, b ?? {}); }
  del(u: string) { return this.req('DELETE', u); }
}

export async function login(email: string) {
  const { base } = await start();
  const c = new Client(base);
  const r = await c.post('/auth/dev-login', { email });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(r.data)}`);
  return c;
}
export const fileForm = (field: string, name: string, content: string | Buffer, extra: Record<string, string> = {}) => {
  const f = new FormData();
  f.append(field, new Blob([content]), name);
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  return f;
};
