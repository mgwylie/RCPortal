import { config } from '../config.js';
import { bool, page, pick, str, tvf } from './navClient.js';
import { fakeNav } from './fakeNav.js';

/**
 * Everything RCPortal reads from Navision. Navision is authoritative for all of it.
 *
 *  Jobs            RCPPortalJobList            (new TVF, nav/RCPPortalJobList.sql): job, customer, corporation
 *                                               (the "parent customer"), opportunity, job SharePoint folder
 *  Job tasks       RCPTimeJobTaskList          (RCPTime2026's existing TVF – same pull as RCPTime)
 *  Task line type  RCPPortalJobTaskSubService  (new TVF): each task line's Sub-Service Code (Job Task field 50008)
 *                                               and its name – the "task line type" workflows are offered for
 *  Job team        RCPPortalJobTeam            (new TVF): Executive, Director, Project Manager of the job and the
 *                                               Opportunity Team of the opportunity the job was created from
 *  Job contacts    RCPTime2026OpportunityContacts(*, JobNo) (existing TVF – the Job Card's contact list)
 *  Contact's jobs  RCPPortalContactJobs(Email) (new TVF): the same contact lists, looked up by e-mail address
 *  RCP resources   Resources page: User ID = RCPINC\<e-mail name>, else the resource already linked to the user
 *                  (RCPTime2026 navPermissions.fetchResourceInfo – the same rule and data)
 */
export interface NavJob { jobNo: string; description: string; status: string; isActive: boolean; customerNo: string; customerName: string; corporationNo: string; corporationName: string; opportunityNo: string; jobFolder: string }
/** taskType = the task line's Sub-Service Code; taskTypeName = its name. */
export interface NavTask { jobNo: string; taskNo: string; description: string; taskType: string; taskTypeName: string; isActive: boolean }
export interface NavTeamMember { jobNo: string; resourceNo: string; role: 'executive' | 'director' | 'project_manager' | 'opportunity_team'; name: string; email: string }
export interface NavContact { contactNo: string; name: string; email: string; companyName: string; jobTitle: string; phone: string }
export interface NavResource { resourceNo: string; name: string; userId: string; byResourceNo?: boolean }

export interface NavSource {
  jobs(): Promise<NavJob[]>;
  tasks(): Promise<NavTask[]>;
  team(): Promise<NavTeamMember[]>;
  jobContacts(jobNo: string): Promise<NavContact[]>;
  /** The jobs on whose contact list a contact with this e-mail address is (client access). */
  jobsForContactEmail(email: string): Promise<{ jobNo: string; contactNo: string }[]>;
  /** RCPTime2026's rule: the Resource whose User ID is <domain>\\<e-mail name>; when none has it, the resource already
   *  linked to this person (knownResourceNo – an alias sign-in address, or set by an administrator). */
  resourceFor(email: string, knownResourceNo?: string | null): Promise<NavResource | null>;
}

const ROLE: Record<string, NavTeamMember['role']> = { EXECUTIVE: 'executive', DIRECTOR: 'director', PROJECTMANAGER: 'project_manager', PM: 'project_manager', OPPORTUNITYTEAM: 'opportunity_team', OPPTEAM: 'opportunity_team' };

/** DOMAIN\\name → name@<first RCP e-mail domain> (RCPTime2026 navEmailOf: a resource's User ID as an e-mail address). */
export function emailFromUserId(userId: string): string {
  const name = String(userId || '').split('\\').pop()?.trim() || '';
  return name && config.rcpDomains[0] ? `${name}@${config.rcpDomains[0]}`.toLowerCase() : '';
}

const apiNav: NavSource = {
  async jobs() {
    return (await tvf('RCPPortalJobList')).map((j) => ({
      jobNo: pick(j, ['JobNo']), description: pick(j, ['Description', 'JobDescription']), status: pick(j, ['Status']),
      isActive: bool(pick(j, ['IsActive', 'JobActive']) || '1'), customerNo: pick(j, ['BillToCustomerNo', 'CustomerNo']), customerName: pick(j, ['CustomerName']),
      corporationNo: pick(j, ['CorporationNo']), corporationName: pick(j, ['CorporationName']), opportunityNo: pick(j, ['OpportunityNo']), jobFolder: pick(j, ['JobFolder']),
    })).filter((j) => j.jobNo);
  },
  async tasks() {
    const [list, sub] = await Promise.all([tvf('RCPTimeJobTaskList'), tvf('RCPPortalJobTaskSubService')]);
    const subs = new Map(sub.map((s) => [`${pick(s, ['JobNo'])}|${pick(s, ['JobTaskNo'])}`, { code: pick(s, ['SubServiceCode']), name: pick(s, ['SubServiceName']) }]));
    return list.map((t) => {
      const jobNo = pick(t, ['JobNo']), taskNo = pick(t, ['JobTaskNo']);
      const s = subs.get(`${jobNo}|${taskNo}`);
      return { jobNo, taskNo, description: pick(t, ['JobTaskDescription']), taskType: s?.code || '', taskTypeName: s?.name || '', isActive: bool(pick(t, ['JobTaskActive']) || '1') };
    }).filter((t) => t.jobNo && t.taskNo);
  },
  async team() {
    return (await tvf('RCPPortalJobTeam')).map((r) => ({
      jobNo: pick(r, ['JobNo']), resourceNo: pick(r, ['ResourceNo']), role: ROLE[pick(r, ['Role']).replace(/[\s_]/g, '').toUpperCase()] ?? 'opportunity_team',
      name: pick(r, ['ResourceName', 'Name']), email: (pick(r, ['Email', 'EMail']) || emailFromUserId(pick(r, ['UserID', 'User_ID']))).toLowerCase(),
    })).filter((r) => r.jobNo && r.resourceNo);
  },
  async jobContacts(jobNo) {
    return (await tvf('RCPTime2026OpportunityContacts', ['*', jobNo])).map((c) => ({
      contactNo: pick(c, ['ContactNo']), name: pick(c, ['Name']), email: pick(c, ['Email']).toLowerCase(), companyName: pick(c, ['CompanyName']), jobTitle: pick(c, ['JobTitle']), phone: pick(c, ['Phone']),
    })).filter((c) => c.contactNo);
  },
  async jobsForContactEmail(email) {
    return (await tvf('RCPPortalContactJobs', [email.toLowerCase()])).map((r) => ({ jobNo: pick(r, ['JobNo']), contactNo: pick(r, ['ContactNo']) })).filter((r) => r.jobNo && r.contactNo);
  },
  async resourceFor(email, knownResourceNo) {
    const name = String(email || '').split('@')[0];
    let recs = name ? await page('Resources', [{ Field: 'User_ID', Criteria: `${config.nav.domainPrefix}\\${name}` }]) : [];
    let byResourceNo = false;
    if (!recs.length && knownResourceNo) { recs = await page('Resources', [{ Field: 'No', Criteria: String(knownResourceNo) }]); byResourceNo = recs.length > 0; }
    const r = recs[0];
    return r ? { resourceNo: pick(r, ['No', 'No_']), name: pick(r, ['Name']), userId: pick(r, ['User_ID']), byResourceNo } : null;
  },
};

export const nav: NavSource = config.nav.mode === 'api' ? apiNav : fakeNav;
export { str };
