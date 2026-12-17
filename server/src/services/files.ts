import crypto from 'node:crypto';
import path from 'node:path';
import { db, insertId } from '../db/knex.js';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { GraphAuth } from '../graph/userToken.js';
import { safeName, sharePoint, SpItem, sha256 } from '../graph/sharepoint.js';
import { blobs } from '../storage/blob.js';
import { initialScan } from '../storage/scan.js';
import { getBool, getSetting } from '../settings.js';
import type { PortalUser } from '../types.js';

/**
 * Where portal data is saved (requirement 20): <job folder from Navision>\<ClientDataSubfolderName>[\<A123 activity>],
 * created when missing, written with the acting RCP user's own SharePoint access. The file stays in SharePoint; the
 * portal keeps a link (job_files) and attaches it to activities (activity_files) – requirement 22.
 */
export async function jobFolder(auth: GraphAuth, jobNo: string): Promise<SpItem> {
  const job = await db('nav_jobs').where({ job_no: jobNo }).first();
  if (!job) throw new HttpError(404, 'Job not found');
  return sharePoint.folder(auth, job.job_folder);
}
export async function clientDataFolder(auth: GraphAuth, jobNo: string, activity?: { id: number; title: string } | null): Promise<SpItem> {
  const base = await sharePoint.ensureFolder(auth, await jobFolder(auth, jobNo), await getSetting('clientDataSubfolder'));
  if (activity && (await getBool('activitySubfolders'))) return sharePoint.ensureFolder(auth, base, safeName(`A${activity.id} ${activity.title}`).slice(0, 80));
  return base;
}

export async function registerSpItem(jobNo: string, it: SpItem, source: string, userId: number | null) {
  const existing = await db('job_files').where({ drive_id: it.driveId, item_id: it.id }).first();
  if (existing) return existing.id as number;
  return insertId('job_files', { job_no: jobNo, drive_id: it.driveId, item_id: it.id, web_url: it.webUrl?.slice(0, 1000) ?? null, name: it.name.slice(0, 400), folder_path: it.path?.slice(0, 1000) ?? null, size: it.size ?? null, source, created_by: userId, created_at: new Date() });
}

/** Saves a file into the job (and optionally attaches it to an activity). */
export async function saveToJob(auth: GraphAuth, user: PortalUser | null, p: { jobNo: string; name: string; data: Buffer; source: string; activity?: any; role?: string; rcpOnly?: boolean }) {
  const folder = await clientDataFolder(auth, p.jobNo, p.activity);
  const item = await sharePoint.upload(auth, folder, p.name, p.data);
  const fileId = await registerSpItem(p.jobNo, item, p.source, user?.id ?? null);
  if (p.activity) await attach(p.activity.id, fileId, p.role || 'reference', !!p.rcpOnly, user?.id ?? null);
  return { fileId, item };
}

export async function attach(activityId: number, jobFileId: number, role: string, rcpOnly: boolean, userId: number | null) {
  const ex = await db('activity_files').where({ activity_id: activityId, job_file_id: jobFileId }).first();
  if (ex) { await db('activity_files').where({ id: ex.id }).update({ role, rcp_only: rcpOnly }); return ex.id; }
  return insertId('activity_files', { activity_id: activityId, job_file_id: jobFileId, role, rcp_only: rcpOnly, attached_by: userId, attached_at: new Date() });
}

// ------------------------------------------------------------------ staging (files from outside RCP)
export async function stageUpload(user: PortalUser | { email: string } | null, p: { jobNo: string; name: string; data: Buffer; contentType?: string; activityId?: number | null; worksheetId?: number | null; worksheetItem?: string | null; seriesKey?: string | null; note?: string | null }) {
  if (p.data.length > config.maxUploadMb * 1024 * 1024) throw new HttpError(413, `Files can be at most ${config.maxUploadMb} MB`);
  const name = safeName(p.name);
  const blobPath = `${p.jobNo}/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}${path.extname(name).toLowerCase().replace(/[^.a-z0-9]/g, '')}`;
  await blobs.put(config.storage.stagingContainer, blobPath, p.data, p.contentType);
  const id = await insertId('staged_uploads', {
    job_no: p.jobNo, activity_id: p.activityId ?? null, worksheet_id: p.worksheetId ?? null, worksheet_item: p.worksheetItem ?? null, series_key: p.seriesKey ?? null,
    blob_path: blobPath, name, content_type: p.contentType?.slice(0, 200) ?? null, size: p.data.length, sha256: sha256(p.data), scan_status: 'pending', status: 'pending', note: p.note ?? null,
    uploaded_by: (user as any)?.id ?? null, uploaded_by_email: user?.email ?? null, uploaded_at: new Date(),
  });
  await initialScan(id, p.data);
  return id;
}

// ------------------------------------------------------------------ files shared with clients (requirement 29)
/** Copies a SharePoint file (with the RCP user's access) to blob storage as the next read-only version of a series. */
export async function shareVersion(auth: GraphAuth, user: PortalUser, p: { activity: any; jobFileId: number; seriesKey?: string | null; note?: string | null }) {
  const f = await db('job_files').where({ id: p.jobFileId }).first();
  if (!f) throw new HttpError(404, 'File not found');
  const data = await sharePoint.download(auth, f.drive_id, f.item_id);
  return addSharedVersion(user.id, { activity: p.activity, jobFileId: f.id, name: f.name, data, direction: 'to_client', seriesKey: p.seriesKey, note: p.note });
}

export async function addSharedVersion(userId: number | null, p: { activity: any; jobFileId?: number | null; name: string; data: Buffer; contentType?: string; direction: 'to_client' | 'from_client'; seriesKey?: string | null; note?: string | null }) {
  const series = p.seriesKey || crypto.randomUUID();
  const last = await db('shared_files').where({ series_key: series }).max({ v: 'version_no' }).first();
  const version = Number(last?.v || 0) + 1;
  if (p.seriesKey && version === 1) throw new HttpError(404, 'Shared file not found');
  const blobPath = `${p.activity.job_no}/${series}/v${version}/${safeName(p.name)}`;
  await blobs.put(config.storage.sharedContainer, blobPath, p.data, p.contentType);
  const id = await insertId('shared_files', {
    series_key: series, version_no: version, job_no: p.activity.job_no, activity_id: p.activity.id, job_file_id: p.jobFileId ?? null, direction: p.direction,
    blob_path: blobPath, name: safeName(p.name), content_type: p.contentType ?? contentTypeOf(p.name), size: p.data.length, sha256: sha256(p.data), note: p.note ?? null, created_by: userId, created_at: new Date(),
  });
  return { id, series, version };
}

const TYPES: Record<string, string> = { '.pdf': 'application/pdf', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.doc': 'application/msword', '.xls': 'application/vnd.ms-excel', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.txt': 'text/plain', '.csv': 'text/csv', '.zip': 'application/zip', '.eml': 'message/rfc822', '.msg': 'application/vnd.ms-outlook' };
export const contentTypeOf = (name: string) => TYPES[path.extname(name).toLowerCase()] || 'application/octet-stream';

/** Sends a stored file to the browser as an attachment (never rendered inline from our origin, except PDFs). */
export function sendFile(res: any, name: string, data: Buffer, type?: string) {
  const ct = type || contentTypeOf(name);
  const inline = ct === 'application/pdf';
  res.setHeader('Content-Type', inline ? ct : 'application/octet-stream');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${name.replace(/[^\w .()-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(data);
}
