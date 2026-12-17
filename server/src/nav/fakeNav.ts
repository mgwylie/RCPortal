import type { NavContact, NavJob, NavSource, NavTask, NavTeamMember } from './navision.js';

/**
 * Sample Navision data for development and automated tests (NAV_MODE=fake, the default when NAV_API_URL is not set).
 * Tests may replace any list through `fakeData`.
 */
const folder = (corp: string, job: string) => `https://example.sharepoint.com/sites/Clients/Shared Documents/${corp}/${job}`;
export const fakeData = {
  jobs: [
    { jobNo: '26-1001', description: 'DIMP plan update 2026', status: 'Open', isActive: true, customerNo: 'C100', customerName: 'Bayou Gas Company', corporationNo: 'K100', corporationName: 'Bayou Energy Holdings', opportunityNo: 'OP-501', jobFolder: folder('Bayou Energy Holdings', '26-1001 - DIMP plan update 2026') },
    { jobNo: '26-1002', description: 'Annual report review 2026', status: 'Open', isActive: true, customerNo: 'C101', customerName: 'Bayou Gas North', corporationNo: 'K100', corporationName: 'Bayou Energy Holdings', opportunityNo: 'OP-502', jobFolder: folder('Bayou Energy Holdings', '26-1002 - Annual report review 2026') },
    { jobNo: '26-2001', description: 'Integrity program audit', status: 'Open', isActive: true, customerNo: 'C200', customerName: 'Prairie Pipeline LLC', corporationNo: 'K200', corporationName: 'Prairie Pipeline LLC', opportunityNo: 'OP-601', jobFolder: folder('Prairie Pipeline LLC', '26-2001 - Integrity program audit') },
  ] as NavJob[],
  tasks: [
    ...['26-1001', '26-1002', '26-2001'].flatMap((j) => [
      { jobNo: j, taskNo: '100', description: 'Data collection', taskType: 'DATA', taskTypeName: 'Data collection', isActive: true },
      { jobNo: j, taskNo: '200', description: 'Analysis and report', taskType: 'REPORT', taskTypeName: 'Reporting', isActive: true },
      { jobNo: j, taskNo: '300', description: 'Client review and final', taskType: 'REVIEW', taskTypeName: 'Review', isActive: true },
    ]),
  ] as NavTask[],
  team: [
    { jobNo: '26-1001', resourceNo: 'R001', role: 'project_manager', name: 'Pat Manager', email: 'pm@rcp.com' },
    { jobNo: '26-1001', resourceNo: 'R002', role: 'director', name: 'Dana Director', email: 'director@rcp.com' },
    { jobNo: '26-1001', resourceNo: 'R003', role: 'executive', name: 'Eve Executive', email: 'exec@rcp.com' },
    { jobNo: '26-1002', resourceNo: 'R002', role: 'director', name: 'Dana Director', email: 'director@rcp.com' },
    { jobNo: '26-1002', resourceNo: 'R001', role: 'project_manager', name: 'Pat Manager', email: 'pm@rcp.com' },
    { jobNo: '26-2001', resourceNo: 'R004', role: 'opportunity_team', name: 'Sam Sales', email: 'sales@rcp.com' },
    { jobNo: '26-2001', resourceNo: 'R003', role: 'executive', name: 'Eve Executive', email: 'exec@rcp.com' },
  ] as NavTeamMember[],
  contacts: {
    '26-1001': [
      { contactNo: 'CT001', name: 'Jane Client', email: 'jane@bayougas.example', companyName: 'Bayou Gas Company', jobTitle: 'Compliance Manager', phone: '' },
      { contactNo: 'CT002', name: 'Bob Operator', email: 'bob@bayougas.example', companyName: 'Bayou Gas Company', jobTitle: 'Operations', phone: '' },
    ],
    '26-1002': [
      { contactNo: 'CT001', name: 'Jane Client', email: 'jane@bayougas.example', companyName: 'Bayou Gas Company', jobTitle: 'Compliance Manager', phone: '' },
    ],
    '26-2001': [
      { contactNo: 'CT010', name: 'Paula Prairie', email: 'paula@prairie.example', companyName: 'Prairie Pipeline LLC', jobTitle: 'VP Operations', phone: '' },
      // an RCP employee who is a client contact on this job (requirement 8: RCP and client modes)
      { contactNo: 'CT011', name: 'Ann Analyst', email: 'ann@rcp.com', companyName: 'RCP', jobTitle: 'Analyst', phone: '' },
    ],
  } as Record<string, NavContact[]>,
  resources: [
    { resourceNo: 'R001', name: 'Pat Manager', email: 'pm@rcp.com' },
    { resourceNo: 'R002', name: 'Dana Director', email: 'director@rcp.com' },
    { resourceNo: 'R003', name: 'Eve Executive', email: 'exec@rcp.com' },
    { resourceNo: 'R004', name: 'Sam Sales', email: 'sales@rcp.com' },
    { resourceNo: 'R005', name: 'Ann Analyst', email: 'ann@rcp.com' },
    { resourceNo: 'R009', name: 'Adam Admin', email: 'admin@rcp.com' },
  ],
};

export const fakeNav: NavSource = {
  async jobs() { return fakeData.jobs.map((j) => ({ ...j })); },
  async tasks() { return fakeData.tasks.map((t) => ({ ...t })); },
  async team() { return fakeData.team.map((t) => ({ ...t })); },
  async jobContacts(jobNo) { return (fakeData.contacts[jobNo] || []).map((c) => ({ ...c })); },
  async jobsForContactEmail(email) {
    const e = String(email).toLowerCase();
    return Object.entries(fakeData.contacts).flatMap(([jobNo, cs]) => cs.filter((c) => c.email === e).map((c) => ({ jobNo, contactNo: c.contactNo })));
  },
  async resourceFor(email, knownResourceNo) {
    const byName = fakeData.resources.find((r) => r.email === String(email).toLowerCase());
    if (byName) return { resourceNo: byName.resourceNo, name: byName.name, userId: `RCPINC\\${byName.email.split('@')[0]}` };
    const byNo = knownResourceNo ? fakeData.resources.find((r) => r.resourceNo === knownResourceNo) : undefined;
    return byNo ? { resourceNo: byNo.resourceNo, name: byNo.name, userId: `RCPINC\\${byNo.email.split('@')[0]}`, byResourceNo: true } : null;
  },
};
