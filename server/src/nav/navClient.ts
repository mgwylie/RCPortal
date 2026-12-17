import { config } from '../config.js';

/**
 * Navision API client – the same calls, settings and response handling as RCPTime2026 (TimeEntry2026
 * server/services/navSync.js navFetch / navGet): reads are SQL table-valued functions through the API
 * (`/sql/dbo.<TVF>?params=...`), Resources come from the Resources page. RCPortal only reads from Navision.
 */
const NAV_DOWN = 'The Navision server is not responding. Please contact your system administrator to verify the Nav service is running.';

function withAltSql(endpoint: string) {
  if (!config.nav.useAltSql) return endpoint;
  return `${endpoint}${endpoint.includes('?') ? '&' : '?'}altSQL=true`;
}
const apiMap = () => {
  const m = config.nav.apiMap.trim();
  return m ? '/' + m.replace(/^\/+/, '').replace(/\/+$/, '') : '';
};

function rows(json: any): any[] {
  if (Array.isArray(json)) return json;
  if (Array.isArray(json?.data)) return json.data;
  if (Array.isArray(json?.value)) return json.value;
  if (json?.d) { if (Array.isArray(json.d.results)) return json.d.results; if (Array.isArray(json.d)) return json.d; }
  for (const k of Object.keys(json || {})) if (Array.isArray(json[k])) return json[k];
  throw new Error(`Unexpected Navision API response shape (keys: ${Object.keys(json || {}).join(', ')})`);
}

async function call(url: string): Promise<any> {
  if (!config.nav.apiUrl) throw new Error('NAV_API_URL is not configured');
  if (!config.nav.bearerToken) throw new Error('NAV_BEARER_TOKEN is not configured');
  let res: Response;
  try {
    res = await fetch(url, { headers: { Authorization: `Bearer ${config.nav.bearerToken}`, Accept: 'application/json' }, signal: AbortSignal.timeout(120_000) });
  } catch (e: any) {
    throw Object.assign(new Error(NAV_DOWN), { navServerDown: true, cause: e });
  }
  if (!res.ok) throw new Error(`Navision API ${res.status}: ${(await res.text().catch(() => '')).slice(0, 500)}`);
  return res.json();
}

/** A table-valued function: `tvf('RCPTimeJobTaskList')`, `tvf('RCPTime2026OpportunityContacts', ['*', jobNo])`. */
export async function tvf(name: string, params?: string[]): Promise<any[]> {
  const p = params ? `?params=${params.map((x) => encodeURIComponent(x || '*')).join(',')}` : '';
  return rows(await call(`${config.nav.apiUrl}${withAltSql(`/sql/dbo.${name}${p}`)}`));
}

/** A Navision page (OData-style): `page('Resources', [{ Field: 'User_ID', Criteria: 'RCPINC\\jdoe' }])`. */
export async function page(name: string, filters?: { Field: string; Criteria: string }[]): Promise<any[]> {
  const f = filters ? `?filters=${encodeURIComponent(JSON.stringify(filters))}` : '';
  const json = await call(`${config.nav.apiUrl}${apiMap()}/page/${name}${f}`);
  return json?.value || json?.data || (Array.isArray(json) ? json : []);
}

export const str = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
export const bool = (v: unknown) => v === true || v === 1 || v === '1' || /^(true|yes)$/i.test(String(v ?? ''));
/** First present field of several possible names (Navision API field names differ between endpoints). */
export function pick(r: any, names: string[]): string {
  for (const n of names) {
    if (r?.[n] !== undefined && r[n] !== null) return str(r[n]);
    const k = Object.keys(r || {}).find((x) => x.toLowerCase() === n.toLowerCase());
    if (k && r[k] !== null && r[k] !== undefined) return str(r[k]);
  }
  return '';
}
