import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { graph, GraphAuth } from './userToken.js';

/**
 * The job's SharePoint folder (Navision "Job Folder"), read and written with the signed-in RCP user's own access.
 * Clients never reach SharePoint: what they see is copied to blob storage by an RCP user (shared files).
 */
export interface SpItem { driveId: string; id: string; name: string; webUrl: string; size?: number; isFolder: boolean; path?: string; lastModified?: string; lastModifiedBy?: string }

export interface SharePoint {
  /** The folder behind a SharePoint folder link. */
  folder(auth: GraphAuth, url: string): Promise<SpItem>;
  /** A child folder, created if missing. */
  ensureFolder(auth: GraphAuth, parent: SpItem, name: string): Promise<SpItem>;
  /** Uploads a file into a folder; an existing name gets " (2)" etc. */
  upload(auth: GraphAuth, folder: SpItem, name: string, data: Buffer): Promise<SpItem>;
  list(auth: GraphAuth, folder: SpItem, depth?: number): Promise<SpItem[]>;
  item(auth: GraphAuth, driveId: string, itemId: string): Promise<SpItem>;
  download(auth: GraphAuth, driveId: string, itemId: string): Promise<Buffer>;
}

export const safeName = (s: string) => String(s || 'file').replace(/[\\/:*?"<>|#%~&{}]+/g, ' ').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 180) || 'file';

// ------------------------------------------------------------------ Microsoft Graph
const toItem = (x: any, driveId?: string): SpItem => ({
  driveId: x.parentReference?.driveId || driveId || '', id: x.id, name: x.name, webUrl: x.webUrl, size: x.size, isFolder: !!x.folder,
  path: x.parentReference?.path ? decodeURIComponent(String(x.parentReference.path).replace(/^.*root:/, '')) : undefined,
  lastModified: x.lastModifiedDateTime, lastModifiedBy: x.lastModifiedBy?.user?.displayName,
});
const shareId = (url: string) => 'u!' + Buffer.from(url).toString('base64').replace(/=+$/, '').replace(/\//g, '_').replace(/\+/g, '-');
const SELECT = '$select=id,name,webUrl,size,folder,file,parentReference,lastModifiedDateTime,lastModifiedBy';

const graphSp: SharePoint = {
  async folder(auth, url) {
    if (!/^https:\/\//i.test(url || '')) throw new HttpError(400, 'The job has no SharePoint folder in Navision (Job Card › Job Folder).');
    const x = await graph(auth, `/shares/${shareId(url)}/driveItem?${SELECT}`);
    if (!x.folder) throw new HttpError(400, 'The job folder link in Navision is a file, not a folder.');
    return toItem(x);
  },
  async ensureFolder(auth, parent, name) {
    const clean = safeName(name);
    try {
      return toItem(await graph(auth, `/drives/${parent.driveId}/items/${parent.id}:/${encodeURIComponent(clean)}?${SELECT}`), parent.driveId);
    } catch (e: any) {
      if (e.status !== 404) throw e;
    }
    try {
      return toItem(await graph(auth, `/drives/${parent.driveId}/items/${parent.id}/children`, { method: 'POST', body: JSON.stringify({ name: clean, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }) }), parent.driveId);
    } catch (e: any) {
      // created at the same moment by someone else
      return toItem(await graph(auth, `/drives/${parent.driveId}/items/${parent.id}:/${encodeURIComponent(clean)}?${SELECT}`), parent.driveId);
    }
  },
  async upload(auth, folder, name, data) {
    const clean = safeName(name);
    if (data.length <= 4 * 1024 * 1024) {
      const x = await graph(auth, `/drives/${folder.driveId}/items/${folder.id}:/${encodeURIComponent(clean)}:/content?@microsoft.graph.conflictBehavior=rename`, { method: 'PUT', body: new Uint8Array(data), headers: { 'Content-Type': 'application/octet-stream' } });
      return toItem(x, folder.driveId);
    }
    // larger files: an upload session, 5 MiB chunks (multiple of 320 KiB)
    const session = await graph(auth, `/drives/${folder.driveId}/items/${folder.id}:/${encodeURIComponent(clean)}:/createUploadSession`, { method: 'POST', body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'rename' } }) });
    const CHUNK = 320 * 1024 * 16;
    let last: any = null;
    for (let i = 0; i < data.length; i += CHUNK) {
      const part = data.subarray(i, Math.min(i + CHUNK, data.length));
      const res = await fetch(session.uploadUrl, { method: 'PUT', body: new Uint8Array(part), headers: { 'Content-Range': `bytes ${i}-${i + part.length - 1}/${data.length}`, 'Content-Length': String(part.length) } });
      if (!res.ok) throw new HttpError(502, `SharePoint upload failed (${res.status})`);
      last = await res.json();
    }
    return toItem(last, folder.driveId);
  },
  async list(auth, folder, depth = 3) {
    const out: SpItem[] = [];
    const walk = async (f: SpItem, d: number, prefix: string) => {
      let next: string | null = `/drives/${f.driveId}/items/${f.id}/children?${SELECT}&$top=500`;
      while (next) {
        const page: any = await graph(auth, next);
        for (const x of page.value || []) {
          const it = { ...toItem(x, f.driveId), path: prefix };
          out.push(it);
          if (it.isFolder && d > 1 && out.length < 3000) await walk(it, d - 1, `${prefix}/${it.name}`);
        }
        next = page['@odata.nextLink'] || null;
      }
    };
    await walk(folder, depth, '');
    return out;
  },
  async item(auth, driveId, itemId) { return toItem(await graph(auth, `/drives/${driveId}/items/${itemId}?${SELECT}`), driveId); },
  async download(auth, driveId, itemId) { return graph(auth, `/drives/${driveId}/items/${itemId}/content`) as Promise<Buffer>; },
};

// ------------------------------------------------------------------ local folder (development and tests)
/** Emulates SharePoint with a folder: the "drive" is the root folder, item ids are base64url relative paths. */
const root = () => config.sharePointLocalRoot;
const idOf = (rel: string) => Buffer.from(rel || '/').toString('base64url');
const relOf = (id: string) => { const r = Buffer.from(id, 'base64url').toString('utf8'); if (r.includes('..')) throw new HttpError(400, 'Invalid item'); return r === '/' ? '' : r; };
const localItem = (rel: string): SpItem => {
  const abs = path.join(root(), rel);
  const st = fs.statSync(abs);
  return { driveId: 'local', id: idOf(rel), name: path.basename(rel) || 'root', webUrl: `https://example.sharepoint.com/local/${rel.split('/').map(encodeURIComponent).join('/')}`, size: st.isFile() ? st.size : undefined, isFolder: st.isDirectory(), lastModified: st.mtime.toISOString() };
};
const localSp: SharePoint = {
  async folder(_a, url) {
    if (!/^https:\/\//i.test(url || '')) throw new HttpError(400, 'The job has no SharePoint folder in Navision (Job Card › Job Folder).');
    const rel = decodeURIComponent(new URL(url).pathname).replace(/^\/+/, '').replace(/\.\./g, '');
    fs.mkdirSync(path.join(root(), rel), { recursive: true });
    return localItem(rel);
  },
  async ensureFolder(_a, parent, name) {
    const rel = path.posix.join(relOf(parent.id), safeName(name));
    fs.mkdirSync(path.join(root(), rel), { recursive: true });
    return localItem(rel);
  },
  async upload(_a, folder, name, data) {
    const dir = relOf(folder.id);
    const clean = safeName(name);
    const ext = path.extname(clean), base = clean.slice(0, clean.length - ext.length);
    let rel = path.posix.join(dir, clean);
    for (let i = 2; fs.existsSync(path.join(root(), rel)); i++) rel = path.posix.join(dir, `${base} ${i}${ext}`);
    fs.writeFileSync(path.join(root(), rel), data);
    return localItem(rel);
  },
  async list(_a, folder, depth = 3) {
    const out: SpItem[] = [];
    const walk = (rel: string, d: number, prefix: string) => {
      for (const n of fs.readdirSync(path.join(root(), rel)).sort()) {
        const r = path.posix.join(rel, n);
        const it = { ...localItem(r), path: prefix };
        out.push(it);
        if (it.isFolder && d > 1) walk(r, d - 1, `${prefix}/${n}`);
      }
    };
    walk(relOf(folder.id), depth, '');
    return out;
  },
  async item(_a, _d, id) { const rel = relOf(id); if (!fs.existsSync(path.join(root(), rel))) throw new HttpError(404, 'Not found in SharePoint.'); return localItem(rel); },
  async download(_a, _d, id) { return fs.readFileSync(path.join(root(), relOf(id))); },
};

export const sharePoint: SharePoint = config.sharePointMode === 'graph' ? graphSp : localSp;
export const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
