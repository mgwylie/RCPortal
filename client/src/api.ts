/** CrawfishDimple's API helper (same session cookie, CSRF header and 401 handling) – shared, not copied. */
import { api as cdApi, ApiError } from '@cd/api';
export { ApiError, fmtDate, fmtDateTime, startEmulation, stopEmulation } from '@cd/api';

/** CrawfishDimple's helper plus PATCH (same header, credentials and error handling). */
export const api = {
  ...cdApi,
  patch: async <T = any>(url: string, body?: any): Promise<T> => {
    const r = await fetch(url, { method: 'PATCH', headers: { 'X-Requested-With': 'RCPortal', 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}), credentials: 'same-origin' });
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json() : await r.text();
    if (!r.ok) { throw new ApiError(r.status, (data && data.error) || r.statusText, data?.details); }
    return data;
  },
};

export const fmtSize = (n?: number | null) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** Uploads with progress are plain fetch calls with the same header. */
export async function uploadFiles(url: string, files: FileList | File[], extra: Record<string, string> = {}) {
  const f = new FormData();
  for (const x of Array.from(files)) f.append('files', x, x.name);
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  return cdApi.upload(url, f);
}

export const STATUS_LABEL: Record<string, [string, string]> = {
  open: ['', 'Open'], draft: ['warn', 'Draft'], sent: ['navy', 'Sent'], awaiting_client: ['warn', 'Waiting for client'], received: ['navy', 'Received'],
  in_review: ['navy', 'In review'], returned: ['warn', 'Returned'], approved: ['ok', 'Approved'], completed: ['ok', 'Completed'], cancelled: ['', 'Cancelled'],
  submitted: ['navy', 'Submitted'], in_progress: ['warn', 'In progress'], pending: ['warn', 'Pending'], clean: ['ok', 'Clean'], malicious: ['err', 'Malicious – removed'], error: ['err', 'Scan error'], rejected: ['', 'Rejected'],
};
export const TYPE_LABEL: Record<string, string> = {
  worksheet: 'Worksheet', client_files: 'Files from client', review: 'For client review', changes: 'Changes', deliverable: 'Final deliverable',
  prior_versions: 'Prior versions', links: 'Links to prior work', logged_action: 'Logged action', note: 'Note', request: 'Request',
};
export const ROLE_LABEL: Record<string, string> = {
  from_client: 'From client', to_client_review: 'Sent for review', change_from_client: 'Change from client', change_to_client: 'Change to client',
  deliverable: 'Final deliverable', prior_version: 'Prior version', reference: 'Reference', email: 'E-mail', output: 'Worksheet output',
};
