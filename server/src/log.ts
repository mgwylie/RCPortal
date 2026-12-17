import { db, json } from './db/knex.js';
import type { PortalUser } from './types.js';

export interface LogEntry {
  action: string;
  jobNo?: string | null;
  activityId?: number | null;
  /** Shown to the job's clients in the activity history (only for activities they can see). */
  clientVisible?: boolean;
  details?: unknown;
}

/**
 * The portal's log of everything that happens (requirement 11): sign-ins, e-mails, worksheet requests, responses,
 * approvals, file postings, access changes, administration. Never throws (a failed log write must not undo the action;
 * it is reported in the application log).
 */
export async function logAction(actor: PortalUser | { email: string; mode: 'link' | 'system' } | null | undefined, e: LogEntry) {
  try {
    const u: any = actor || null;
    await db('activity_log').insert({
      at: new Date(),
      user_id: u?.id ?? null,
      user_email: u?.email ?? null,
      mode: u ? (u.mode ?? 'rcp') : 'system',
      impersonator_email: u?.impersonatedBy?.email ?? null,
      job_no: e.jobNo ?? null,
      activity_id: e.activityId ?? null,
      action: e.action,
      client_visible: !!e.clientVisible,
      details: e.details === undefined ? null : json.str(e.details),
    });
  } catch (err) {
    console.error('[log] failed to record', e.action, err);
  }
}
