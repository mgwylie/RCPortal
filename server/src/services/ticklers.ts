import { db, insertId, json } from '../db/knex.js';
import { config } from '../config.js';
import { logAction } from '../log.js';
import { esc, sendAutomated } from './mail.js';
import type { Tickler } from '../workflows/definition.js';

/**
 * Reminders ("ticklers", requirement 6e): after a worksheet or request is sent and while it is not submitted, the
 * recipients get a reminder every clientEveryDays days, at most clientMax times; RCP is alerted rcpAfterDays after
 * sending and every rcpEveryDays days after that (in-app notification and e-mail to the roles chosen). Automated mail
 * goes through the automated sender (shared mailbox), because no user is signed in when it runs.
 */
const DAY = 86_400_000;

export async function startTickler(activityId: number, worksheetId: number | null, t: Tickler, recipients: string[], creatorId: number) {
  await stopTicklers(activityId, 'restarted');
  const now = Date.now();
  await insertId('ticklers', {
    activity_id: activityId, worksheet_id: worksheetId, active: true,
    client_every_days: t.clientEveryDays || null, client_max: t.clientMax ?? null, client_sent: 0,
    next_client_at: t.clientEveryDays && (t.clientMax ?? 1) > 0 ? new Date(now + t.clientEveryDays * DAY) : null,
    rcp_after_days: t.rcpAfterDays ?? null, rcp_every_days: t.rcpEveryDays || null, rcp_sent: 0,
    next_rcp_at: t.rcpAfterDays !== undefined && t.rcpAfterDays !== null ? new Date(now + t.rcpAfterDays * DAY) : null,
    rcp_roles_json: JSON.stringify({ roles: t.rcpRoles?.length ? t.rcpRoles : ['project_manager'], creatorId }),
    recipients_json: JSON.stringify(recipients), created_at: new Date(),
  });
}

export async function stopTicklers(activityId: number, reason: string) {
  await db('ticklers').where({ activity_id: activityId, active: true }).update({ active: false, stopped_reason: reason });
}

/** In-app notification (and e-mail) to the job's RCP people for an activity. */
export async function notifyRcp(activity: any, text: string, email: boolean, roles: string[] = ['project_manager', 'creator'], creatorId?: number) {
  const team = await db('nav_job_team').where({ job_no: activity.job_no }).whereIn('role', roles.filter((r) => r !== 'creator'));
  const users = team.length ? await db('users').whereIn('nav_resource_no', team.map((t: any) => t.resource_no)).where({ is_active: true }) : [];
  const ids = new Set<number>(users.map((u: any) => u.id));
  const cid = creatorId ?? activity.created_by;
  if (roles.includes('creator') && cid) ids.add(cid);
  for (const id of ids) await insertId('notifications', { user_id: id, job_no: activity.job_no, activity_id: activity.id, text: text.slice(0, 500), created_at: new Date() });
  if (!email) return;
  const addresses = new Set<string>([...team.map((t: any) => t.email).filter(Boolean), ...(await db('users').whereIn('id', [...ids]).select('email')).map((u: any) => u.email)]);
  if (!addresses.size) return;
  await sendAutomated({ to: [...addresses], subject: text, jobNo: activity.job_no, activityId: activity.id, html: `<p>${esc(text)}</p><p><a href="${esc(`${config.baseUrl}/jobs/${encodeURIComponent(activity.job_no)}/activities/${activity.id}`)}">Open the activity</a></p>` })
    .catch((e) => console.error('[notify] e-mail failed', e?.message));
}

export async function runTicklers(now = new Date()) {
  const due = await db('ticklers').where({ active: true }).andWhere((w) => w.where('next_client_at', '<=', now).orWhere('next_rcp_at', '<=', now));
  let sent = 0;
  for (const t of due) {
    const a = await db('activities').where({ id: t.activity_id }).first();
    const ws = t.worksheet_id ? await db('worksheets').where({ id: t.worksheet_id }).first() : null;
    const stillOpen = a && !['completed', 'cancelled', 'received', 'approved'].includes(a.status) && (!ws || ['sent', 'in_progress', 'returned'].includes(ws.status));
    if (!stillOpen) { await db('ticklers').where({ id: t.id }).update({ active: false, stopped_reason: 'no longer outstanding' }); continue; }
    const title = ws?.title || a.title;
    if (t.next_client_at && new Date(t.next_client_at) <= now) {
      const to: string[] = json.parse(t.recipients_json, []);
      const n = t.client_sent + 1;
      if (to.length) {
        await sendAutomated({ to, subject: `Reminder: ${title}`, jobNo: a.job_no, activityId: a.id,
          html: `<p>This is a reminder that RCP is waiting for <b>${esc(title)}</b> (job ${esc(a.job_no)})${a.due_date ? `, due ${esc(String(a.due_date).slice(0, 10))}` : ''}.</p><p><a href="${esc(`${config.baseUrl}/jobs/${encodeURIComponent(a.job_no)}/activities/${a.id}`)}">Open it on the RCP client portal</a> or use the link in the original e-mail.</p><p>If you have already responded or have questions, reply to this e-mail.</p>` })
          .then(() => sent++).catch((e) => console.error('[tickler] reminder failed', e?.message));
        await logAction({ email: 'tickler', mode: 'system' } as any, { action: 'tickler.clientReminder', jobNo: a.job_no, activityId: a.id, clientVisible: true, details: { n, to } });
      }
      const more = t.client_max === null || n < t.client_max;
      await db('ticklers').where({ id: t.id }).update({ client_sent: n, next_client_at: more && t.client_every_days ? new Date(now.getTime() + t.client_every_days * DAY) : null });
    }
    if (t.next_rcp_at && new Date(t.next_rcp_at) <= now) {
      const r = json.parse<{ roles: string[]; creatorId?: number }>(t.rcp_roles_json, { roles: ['project_manager'] });
      const days = Math.floor((now.getTime() - new Date(t.created_at).getTime()) / DAY);
      await notifyRcp(a, `Outstanding ${days} days: "${title}" (job ${a.job_no})`, true, r.roles, r.creatorId);
      await logAction({ email: 'tickler', mode: 'system' } as any, { action: 'tickler.rcpAlert', jobNo: a.job_no, activityId: a.id, details: { roles: r.roles, days } });
      await db('ticklers').where({ id: t.id }).update({ rcp_sent: t.rcp_sent + 1, next_rcp_at: t.rcp_every_days ? new Date(now.getTime() + t.rcp_every_days * DAY) : null });
    }
  }
  return { checked: due.length, sent };
}
