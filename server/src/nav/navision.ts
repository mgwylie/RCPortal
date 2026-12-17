import { config } from '../config.js';
import { bool, page, pick, str, tvf } from './navClient.js';
import { fakeNav } from './fakeNav.js';

/**
 * Everything RCPortal reads from Navision. Navision is authoritative for all of it.
 *
 *  Jobs            RCPPortalJobList            (new TVF, nav/RCPPortalJobList.sql): job, customer, corporation
 *                                               (the "parent customer"), opportunity, job SharePoint folder
 *  Job tasks       RCPTimeJobTaskList          (RCPTime2026's existing TVF – same pull as RCPTime)
 *  Job team        RCPPortalJobTeam            (new TVF): Executive, Director, Project Manager of the job and the
 *                                               Opportunity Team of the opportunity the job was created from
 *  Job contacts    RCPTime2026OpportunityContacts(*, JobNo) (existing TVF – the Job Card's contact list)
 *  Contact's jobs  RCPPortalContactJobs(Email) (new TVF): the same contact lists, looked up by e-mail address
 *  RCP resources   Resources page by User ID (as RCPTime2026 navPermissions.fetchResourceInfo)
 */
export interface NavJob { jobNo: string; description: string; status: string; isActive: boolean; customerNo: string; customerName: string; corporationNo: string; corporationName: string; opportunityNo: string; jobFolder: string }
export interface NavTask { jobNo: string; taskNo: string; description: string; taskType: string; isActive: boolean; raw: Record<string, unknown> }
export interface NavTeamMember { jobNo: string; resourceNo: string; role: 'executive' | 'director' | 'project_manager' | 'opportunity_team'; name: string; email: string }
export interface NavContact { contactNo: string; name: string; email: string; companyName: string; jobTitle: string; phone: string }
export interface NavResource { resourceNo: string; name: string; email: string }

export interface NavSource {
  jobs(): Promise<NavJob[]>;
  tasks(): Promise<NavTask[]>;
  team(): Promise<NavTeamMember[]>;
  jobContacts(jobNo: string): Promise<NavContact[]>;
  /** The jobs on whose contact list a contact with this e-mail address is (client access). */
  jobsForContactEmail(email: string): Promise<{ jobNo: string; contactNo: string }[]>;
  resourceByEmail(email: string): Promise<NavResource | null>;
}

const ROLE: Record<string, NavTeamMember['role']> = { EXECUTIVE: 'executive', DIRECTOR: 'director', PROJECTMANAGER: 'project_manager', PM: 'project_manager', OPPORTUNITYTEAM: 'opportunity_team', OPPTEAM: 'opportunity_team' };

/** DOMAIN\\name → name@<first RCP e-mail domain> (how RCPTime matches a resource's Windows user to the sign-in). */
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
    return (await tvf('RCPTimeJobTaskList')).map((t) => ({
      jobNo: pick(t, ['JobNo']), taskNo: pick(t, ['JobTaskNo']), description: pick(t, ['JobTaskDescription']),
      taskType: pick(t, ['JobTaskType']), isActive: bool(pick(t, ['JobTaskActive']) || '1'), raw: t,
    })).filter((t) => t.jobNo && t.taskNo);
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
  async resourceByEmail(email) {
    const name = String(email || '').split('@')[0];
    if (!name) return null;
    const recs = await page('Resources', [{ Field: 'User_ID', Criteria: `${config.nav.domainPrefix}\\${name}` }]);
    const r = recs[0];
    return r ? { resourceNo: pick(r, ['No', 'No_']), name: pick(r, ['Name']), email: email.toLowerCase() } : null;
  },
};

export const nav: NavSource = config.nav.mode === 'api' ? apiNav : fakeNav;
export { str };
