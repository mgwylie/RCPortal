import { EmailClient } from '@azure/communication-email';
import { DefaultAzureCredential } from '@azure/identity';
import { config } from '../config.js';
import { db } from '../db/knex.js';
import { appGraphToken, graph, GraphAuth } from '../graph/userToken.js';
import { getSetting } from '../settings.js';

/**
 * E-mail (requirement 14).
 *
 *  sendAsUser   while an RCP user is signed in and acts (sends a worksheet, a file for review, a note): Microsoft
 *               Graph /me/sendMail with the user's own delegated Mail.Send – the mail comes from them and is in their
 *               Sent Items; replies go to them.
 *  sendAutomated  reminders (ticklers), sign-in links, alerts – when no user is acting. Recommended: a shared Office
 *               365 mailbox (e.g. portal@rcp.com) through Graph with an application permission restricted to that one
 *               mailbox (Exchange Online RBAC for Applications). Clients reply to a mailbox RCP can watch, sent mail
 *               is retained with RCP's other mail, and no new service is needed. MAIL_PROVIDER=acs uses Azure
 *               Communication Services Email instead (a verified sending domain, no mailbox; for high volume or a
 *               no-reply sender). See docs/DESIGN.md §8.
 * Every message is recorded in email_log; with MAIL_PROVIDER=log nothing leaves the server (development).
 */
export interface Mail { to: string[]; cc?: string[]; subject: string; html: string; jobNo?: string | null; activityId?: number | null; replyTo?: string }

const esc = (s: string) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
export { esc };

async function wrap(m: Mail) {
  const footer = esc(await getSetting('emailFooter'));
  const test = config.environment !== 'production' ? '<p style="color:#b00;font-weight:bold">TEST SYSTEM – not a real request</p>' : '';
  return {
    subject: (config.environment !== 'production' ? '[TEST] ' : '') + m.subject,
    html: `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#222">${test}${m.html}<hr style="border:0;border-top:1px solid #ddd;margin-top:24px"><p style="font-size:12px;color:#777">${footer}</p></div>`,
  };
}

async function record(via: string, from: string, m: Mail, subject: string, html: string, status: string, error?: string) {
  await db('email_log').insert({ at: new Date(), via, from_address: from, to_json: JSON.stringify({ to: m.to, cc: m.cc || [] }), subject: subject.slice(0, 500), body_html: html, job_no: m.jobNo ?? null, activity_id: m.activityId ?? null, status, error: error ?? null });
}

const recipients = (a: string[] = []) => a.filter(Boolean).map((address) => ({ emailAddress: { address } }));

export async function sendAsUser(auth: GraphAuth, m: Mail) {
  const w = await wrap(m);
  if (config.mail.provider === 'log' && config.sharePointMode === 'local') { await record('log', auth.who, m, w.subject, w.html, 'logged'); return; }
  try {
    await graph(auth, '/me/sendMail', { method: 'POST', body: JSON.stringify({ message: { subject: w.subject, body: { contentType: 'HTML', content: w.html }, toRecipients: recipients(m.to), ccRecipients: recipients(m.cc), replyTo: m.replyTo ? recipients([m.replyTo]) : undefined }, saveToSentItems: true }) });
    await record('user', auth.who, m, w.subject, w.html, 'sent');
  } catch (e: any) {
    await record('user', auth.who, m, w.subject, w.html, 'failed', e?.message);
    throw e;
  }
}

export async function sendAutomated(m: Mail) {
  const w = await wrap(m);
  const p = config.mail.provider;
  try {
    if (p === 'graph-mailbox') {
      await graph(await appGraphToken(), `/users/${encodeURIComponent(config.mail.mailbox)}/sendMail`, { method: 'POST', body: JSON.stringify({ message: { subject: w.subject, body: { contentType: 'HTML', content: w.html }, toRecipients: recipients(m.to), ccRecipients: recipients(m.cc), replyTo: m.replyTo || config.mail.replyTo ? recipients([m.replyTo || config.mail.replyTo]) : undefined }, saveToSentItems: true }) });
      await record(p, config.mail.mailbox, m, w.subject, w.html, 'sent');
    } else if (p === 'acs') {
      const client = config.mail.acsConnectionString ? new EmailClient(config.mail.acsConnectionString) : new EmailClient(config.mail.acsEndpoint, new DefaultAzureCredential());
      const poller = await client.beginSend({ senderAddress: config.mail.acsSender, content: { subject: w.subject, html: w.html }, recipients: { to: m.to.map((address) => ({ address })), cc: (m.cc || []).map((address) => ({ address })) }, replyTo: m.replyTo || config.mail.replyTo ? [{ address: m.replyTo || config.mail.replyTo }] : undefined });
      await poller.pollUntilDone();
      await record(p, config.mail.acsSender, m, w.subject, w.html, 'sent');
    } else {
      await record('log', 'portal', m, w.subject, w.html, 'logged');
      if (config.nodeEnv === 'development') console.log(`[mail] (not sent – MAIL_PROVIDER=log) to ${m.to.join(', ')}: ${w.subject}`);
    }
  } catch (e: any) {
    await record(p, p === 'acs' ? config.mail.acsSender : config.mail.mailbox, m, w.subject, w.html, 'failed', e?.message);
    throw e;
  }
}
