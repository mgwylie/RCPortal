import { db } from '../db/knex.js';
import { config } from '../config.js';
import { blobs } from './blob.js';
import { logAction } from '../log.js';

/**
 * Malware scanning of files from outside RCP (requirement 19).
 *
 * Recommended service: Microsoft Defender for Storage with on-upload malware scanning on the storage account. Every
 * blob written to the staging container is scanned by Microsoft (no software to run or update), the verdict is
 * written to the blob index tag "Malware Scanning scan result" ("No threats found" / "Malicious") and published to
 * Event Grid. RCPortal reads the tag (polling every minute) and also accepts the Event Grid event on
 * /api/hooks/malware-scan. A file can be posted to a job only after a clean verdict.
 *
 * SCAN_MODE=none (development and tests only): files are clean unless they contain the EICAR test string.
 */
const TAG = 'Malware Scanning scan result';
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

export async function initialScan(stagedId: number, data: Buffer) {
  if (config.scanMode !== 'none') return; // Defender scans on upload; the verdict arrives as a tag / event
  const bad = data.includes(Buffer.from(EICAR));
  await setVerdict(stagedId, bad ? 'malicious' : 'clean', bad ? 'EICAR test file (development scanner)' : 'Development scanner (SCAN_MODE=none)');
}

export async function setVerdict(stagedId: number, status: 'clean' | 'malicious' | 'error', detail: string) {
  const s = await db('staged_uploads').where({ id: stagedId }).first();
  if (!s || s.scan_status !== 'pending') return;
  await db('staged_uploads').where({ id: stagedId }).update({ scan_status: status, scan_detail: detail.slice(0, 1000) });
  await logAction(null, { action: `upload.scan.${status}`, jobNo: s.job_no, activityId: s.activity_id, details: { stagedId, name: s.name, detail } });
  if (status === 'malicious') {
    // keep the record, remove the content
    await blobs.del(config.storage.stagingContainer, s.blob_path).catch(() => undefined);
  }
}

/** Reads the Defender verdict of files still pending (every minute; files older than 2 hours become "error"). */
export async function pollScanResults() {
  if (config.scanMode !== 'defender') return;
  const pending = await db('staged_uploads').where({ scan_status: 'pending' }).limit(200);
  for (const s of pending) {
    try {
      const tags = await blobs.tags(config.storage.stagingContainer, s.blob_path);
      const v = tags[TAG];
      if (v === 'No threats found') await setVerdict(s.id, 'clean', v);
      else if (v === 'Malicious') await setVerdict(s.id, 'malicious', v);
      else if (Date.now() - new Date(s.uploaded_at).getTime() > 2 * 3600_000) await setVerdict(s.id, 'error', `No scan result after 2 hours${v ? ` (${v})` : ''}`);
    } catch (e: any) {
      console.error('[scan] tag read failed', s.id, e?.message);
    }
  }
}

/** Event Grid "Microsoft.Security.MalwareScanningResult" events (and the subscription validation handshake). */
export async function handleScanEvents(events: any[]): Promise<{ validationResponse?: string }> {
  for (const ev of events || []) {
    if (ev.eventType === 'Microsoft.EventGrid.SubscriptionValidationEvent') return { validationResponse: ev.data?.validationCode };
    if (ev.eventType !== 'Microsoft.Security.MalwareScanningResult') continue;
    const url: string = ev.data?.blobUri || '';
    const marker = `/${config.storage.stagingContainer}/`;
    const i = url.indexOf(marker);
    if (i < 0) continue;
    const blobPath = decodeURIComponent(url.slice(i + marker.length));
    const s = await db('staged_uploads').where({ blob_path: blobPath }).first();
    if (!s) continue;
    const r = ev.data?.scanResultType;
    await setVerdict(s.id, r === 'No threats found' ? 'clean' : r === 'Malicious' ? 'malicious' : 'error', String(r || 'unknown'));
  }
  return {};
}
