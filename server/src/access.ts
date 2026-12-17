import { db } from './db/knex.js';
import { config } from './config.js';
import { HttpError } from './errors.js';
import { nav } from './nav/navision.js';
import { jobContacts } from './nav/sync.js';
import { getBool } from './settings.js';
import type { PortalUser } from './types.js';

/**
 * Who may open a job (requirements 7–9):
 *  RCP mode    the user's Navision resource is the job's Executive, Director or Project Manager, or is on the
 *              Opportunity Team of the opportunity the job was created from (nav_job_team, from Navision);
 *              administrators see every job when ADMINS_SEE_ALL_JOBS (default) – audited by the routes.
 *  Client mode the user's e-mail is on the job's contact list in Navision and portal access is on for that contact
 *              (job_contact_access; default per Admin › Settings). Works the same for an RCP employee who is a job
 *              contact – they switch to client mode to see the job as the client does.
 */
export interface JobAccess { jobNo: string; mode: 'rcp' | 'client'; roles: string[]; contactNo?: string; viaAdmin?: boolean }

export async function rcpJobNos(user: PortalUser): Promise<string[] | 'all'> {
  if (user.kind !== 'rcp') return [];
  if (user.isAdmin && config.adminsSeeAllJobs) return 'all';
  if (!user.resourceNo) return [];
  return (await db('nav_job_team').where({ resource_no: user.resourceNo }).distinct('job_no')).map((r: any) => r.job_no);
}

/** The jobs whose contact list has this e-mail and where that contact's portal access is on. */
export async function clientJobs(email: string): Promise<{ jobNo: string; contactNo: string }[]> {
  const e = String(email || '').toLowerCase();
  if (!e) return [];
  const listed = await nav.jobsForContactEmail(e);
  if (!listed.length) return [];
  const rows = await db('job_contact_access').whereIn('job_no', listed.map((l) => l.jobNo));
  const def = await getBool('contactAccessDefault');
  return listed.filter((l) => {
    const r = rows.find((x: any) => x.job_no === l.jobNo && x.contact_no === l.contactNo);
    return r ? !!r.enabled : def;
  });
}

export async function jobAccess(user: PortalUser | undefined, jobNo: string): Promise<JobAccess> {
  if (!user) throw new HttpError(401, 'Sign in required');
  const job = await db('nav_jobs').where({ job_no: jobNo }).first();
  if (!job) throw new HttpError(404, 'Job not found');
  if (user.mode === 'rcp' && user.kind === 'rcp') {
    const roles = user.resourceNo ? (await db('nav_job_team').where({ job_no: jobNo, resource_no: user.resourceNo }).select('role')).map((r: any) => r.role) : [];
    if (roles.length) return { jobNo, mode: 'rcp', roles };
    if (user.isAdmin && config.adminsSeeAllJobs) return { jobNo, mode: 'rcp', roles: ['admin'], viaAdmin: true };
    throw new HttpError(403, 'You are not on this job\'s team (Executive, Director, Project Manager or Opportunity Team in Navision).');
  }
  // client mode: verify against Navision's current contact list on every check
  const contact = (await jobContacts(jobNo)).find((c) => c.email && c.email === user.email.toLowerCase());
  if (!contact) throw new HttpError(403, 'You do not have access to this job.');
  const row = await db('job_contact_access').where({ job_no: jobNo, contact_no: contact.contactNo }).first();
  const enabled = row ? !!row.enabled : await getBool('contactAccessDefault');
  if (!enabled) throw new HttpError(403, 'Portal access for this job has not been turned on for you. Please contact your RCP project manager.');
  return { jobNo, mode: 'client', roles: ['client'], contactNo: contact.contactNo };
}

export function requireRcpMode(a: JobAccess) {
  if (a.mode !== 'rcp') throw new HttpError(403, 'Only RCP users can do this.');
}
