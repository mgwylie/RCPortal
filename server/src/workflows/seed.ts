import { db, insertId } from '../db/knex.js';
import { Definition, SCHEMA } from './definition.js';
import type { WorkflowDoc } from './xml.js';
import { config } from '../config.js';

/** Sample sub-service codes exist only in the development data; with real Navision data an administrator attaches the
 *  workflows to RCP's Sub-Service Codes (Workflows › template › sub-services). */
const sample = (codes: string[]) => (config.nav.mode === 'fake' ? codes : []);

/**
 * Workflows installed on first start (each only when its key is missing). The first one is the requirements
 * interview for RCP operations users (requirement 24): it collects their worksheet templates, response deadlines,
 * reminder ("tickler") preferences and questions about how they will use the portal, to build the real workflows.
 */
const yesNo = (id: string, label: string, extra: object = {}) => ({ id, type: 'yesno' as const, label, ...extra });

export const OPS_REQUIREMENTS: WorkflowDoc = {
  key: 'rcportal-requirements-operations',
  name: 'RCPortal requirements – operations interview',
  description: 'Sent to RCP operations users while RCPortal is being built: their current client worksheets (templates), deadlines, reminders and how they will use the portal.',
  taskTypes: [],
  definition: {
    schema: SCHEMA, kind: 'worksheet', activityType: 'worksheet', title: 'RCPortal – how you request information from clients',
    description: 'Requirements interview for operations users.',
    instructions: 'RCP is building **RCPortal**, a client portal where worksheets, files, reviews and deliverables are exchanged with clients and every step is logged.\n\nPlease tell us how you request information from clients today and **upload the worksheets, questionnaires and request letters you use**. Your answers become the first portal workflows. It takes about 20–30 minutes; you can save and come back.',
    dueDays: 10,
    tickler: { clientEveryDays: 4, clientMax: 2, rcpAfterDays: 7, rcpEveryDays: 7, rcpRoles: ['creator'] },
    sections: [
      { id: 'about', title: 'About your work', items: [
        { id: 'name', type: 'text', label: 'Your name', required: true },
        { id: 'role', type: 'text', label: 'Your role / title' },
        { id: 'areas', type: 'multiselect', label: 'Which kinds of work do you request client information for?', required: true, options: [
          { value: 'dimp', label: 'DIMP' }, { value: 'tmp', label: 'TIMP / integrity management' }, { value: 'annual', label: 'PHMSA annual reports' },
          { value: 'incident', label: 'Incident / accident reporting' }, { value: 'oq', label: 'Operator qualification' }, { value: 'pap', label: 'Public awareness' },
          { value: 'audit', label: 'Compliance audits / inspections' }, { value: 'om', label: 'O&M / emergency manuals' }, { value: 'eng', label: 'Engineering / design' }, { value: 'other', label: 'Other' }] },
        { id: 'areasOther', type: 'text', label: 'Other kinds of work', visibleIf: '"other" in answers.areas' },
        { id: 'taskTypes', type: 'textarea', label: 'Which Navision job tasks or sub-services do these requests belong to?', help: 'Workflows can be offered automatically for task lines with certain Sub-Service Codes.' },
        { id: 'jobsPerYear', type: 'number', label: 'About how many client jobs a year involve these requests?' },
      ] },
      { id: 'worksheets', title: 'Your worksheets and requests', description: 'List every worksheet, questionnaire, data request or document request you send to clients.', items: [
        { id: 'requestList', type: 'table', label: 'Requests you send to clients', required: true, minRows: 1, columns: [
          { id: 'name', label: 'Name of the worksheet / request', type: 'text', required: true },
          { id: 'purpose', label: 'Purpose / job type', type: 'text' },
          { id: 'format', label: 'Format today', type: 'select', options: [{ value: 'word', label: 'Word' }, { value: 'excel', label: 'Excel' }, { value: 'pdf', label: 'PDF form' }, { value: 'email', label: 'E-mail' }, { value: 'call', label: 'Phone / meeting' }, { value: 'other', label: 'Other' }] },
          { id: 'frequency', label: 'How often', type: 'select', options: [{ value: 'job', label: 'Once per job' }, { value: 'annual', label: 'Every year' }, { value: 'quarterly', label: 'Quarterly' }, { value: 'adhoc', label: 'As needed' }] },
          { id: 'questions', label: 'About how many questions', type: 'number' },
          { id: 'responseDays', label: 'Days the client gets to respond', type: 'number' },
        ] },
        { id: 'templates', type: 'file', label: 'Upload the templates of these worksheets and requests', help: 'Word, Excel or PDF – blank templates or a recent example with client details removed.', multiple: true, required: true },
        yesNo('sameEveryYear', 'Do you send mostly the same questions to the same client every year?'),
        yesNo('prefillLastYear', 'Should last year\'s answers be filled in for the client to confirm or change?', { visibleIf: 'answers.sameEveryYear = true' }),
        yesNo('usesPhmsa', 'Do any requests ask for data the client reported to PHMSA (annual reports, incidents)?'),
        { id: 'phmsaFields', type: 'textarea', label: 'Which PHMSA data (form, part or fields)?', help: 'The portal can fill these in from PHMSA\'s published data for the client\'s operator ID(s).', visibleIf: 'answers.usesPhmsa = true' },
        { id: 'outputs', type: 'multiselect', label: 'What do you need from a completed worksheet?', options: [
          { value: 'word', label: 'A Word document' }, { value: 'pdf', label: 'A PDF' }, { value: 'excel', label: 'An Excel workbook' }, { value: 'table', label: 'Data in a table for analysis' }, { value: 'none', label: 'Only the answers on the portal' }] },
      ] },
      { id: 'deadlines', title: 'Deadlines', items: [
        { id: 'typicalDays', type: 'number', label: 'Typical number of days a client gets to answer a worksheet', required: true },
        yesNo('regulatoryDates', 'Are some deadlines set by regulatory or contract dates?'),
        { id: 'regulatoryDateList', type: 'table', label: 'Fixed dates the requests work back from', visibleIf: 'answers.regulatoryDates = true', columns: [
          { id: 'what', label: 'What (e.g. PHMSA annual report due)', type: 'text' }, { id: 'date', label: 'Date or rule (e.g. March 15)', type: 'text' }, { id: 'leadDays', label: 'Days before it the client data is needed', type: 'number' }] },
        { id: 'lateHandling', type: 'textarea', label: 'What do you do today when a client is late?' },
      ] },
      { id: 'reminders', title: 'Reminders ("ticklers")', items: [
        yesNo('autoRemind', 'Should the portal remind clients automatically when a request is not answered?', { required: true }),
        { id: 'firstReminderDays', type: 'number', label: 'First reminder how many days after sending?', visibleIf: 'answers.autoRemind = true' },
        { id: 'repeatDays', type: 'number', label: 'Then every how many days?', visibleIf: 'answers.autoRemind = true' },
        { id: 'maxReminders', type: 'number', label: 'At most how many reminders?', visibleIf: 'answers.autoRemind = true' },
        { id: 'remindBefore', type: 'yesno', label: 'Also remind a few days before the due date?', visibleIf: 'answers.autoRemind = true' },
        { id: 'alertWho', type: 'multiselect', label: 'Who at RCP should be alerted when a request is outstanding?', options: [
          { value: 'project_manager', label: 'Project manager' }, { value: 'director', label: 'Director' }, { value: 'executive', label: 'Executive' }, { value: 'sender', label: 'The person who sent it' }, { value: 'admin', label: 'An assistant / admin' }] },
        { id: 'alertAfterDays', type: 'number', label: 'Alert RCP after how many days outstanding?' },
        { id: 'reminderTone', type: 'textarea', label: 'Anything the reminder e-mails should (or should not) say?' },
      ] },
      { id: 'files', title: 'Files, reviews and deliverables', items: [
        { id: 'reviewHow', type: 'multiselect', label: 'How do clients return changes to drafts today?', options: [
          { value: 'tracked', label: 'Word tracked changes' }, { value: 'comments', label: 'Comments in the file' }, { value: 'pdfmarkup', label: 'Marked-up PDF' }, { value: 'email', label: 'In an e-mail' }, { value: 'meeting', label: 'In a meeting' }] },
        { id: 'versioning', type: 'textarea', label: 'How do you name / number versions sent to and from clients?' },
        yesNo('priorDeliverables', 'Is it useful to link last year\'s final deliverables to this year\'s job?'),
        { id: 'largeFiles', type: 'textarea', label: 'Do clients send large files (maps, GIS, databases)? Which kinds and how big?' },
      ] },
      { id: 'portal', title: 'Using the portal', items: [
        { id: 'whoAccess', type: 'textarea', label: 'Which client contacts should have access (all job contacts, only some)?' },
        yesNo('rcpOnlyNotes', 'Do you need notes and files on a job that the client must not see?'),
        yesNo('outlook', 'Would you post client e-mails and attachments to the job from Outlook?'),
        { id: 'useful', type: 'textarea', label: 'What would make the portal most useful to you and your clients?' },
        { id: 'concerns', type: 'textarea', label: 'Any concerns (clients\' IT restrictions, confidentiality, training)?' },
        { id: 'other', type: 'textarea', label: 'Anything else?' },
        { id: 'rcpNotes', type: 'textarea', label: 'RCP project notes (not shown to the person answering)', rcpOnly: true },
      ] },
    ],
    outputs: [
      { id: 'summary', type: 'docx', name: 'RCPortal requirements - {{answers.name}}', title: 'RCPortal requirements – {{answers.name}}', saveToJob: true },
      { id: 'data', type: 'xlsx', name: 'RCPortal requirements - {{answers.name}} (data)', saveToJob: true },
    ],
  } as Definition,
};

export function sampleWorkflowDoc(): WorkflowDoc {
  return {
    key: 'gd-annual-report-data', name: 'Gas distribution annual report – data request', taskTypes: sample(['DATA']),
    description: 'Confirms the client\'s annual report data, prefilled from PHMSA.',
    definition: {
      schema: SCHEMA, kind: 'worksheet', activityType: 'worksheet', title: 'Annual report data – please confirm', dueDays: 21,
      instructions: 'The values below come from last year\'s PHMSA annual report. Please confirm or correct them and answer the questions.',
      tickler: { clientEveryDays: 7, clientMax: 3, rcpAfterDays: 14, rcpEveryDays: 7, rcpRoles: ['project_manager'] },
      sections: [
        { id: 'system', title: 'System', items: [
          { id: 'mainMiles', type: 'number', label: 'Miles of main (total)', required: true, phmsa: { dataset: 'gd_annual', field: 'MMILES_TOTAL', year: 'latest', mode: 'prefill' } },
          { id: 'services', type: 'number', label: 'Number of services (total)', required: true, phmsa: { dataset: 'gd_annual', field: 'NUM_SRVS_TOTAL', year: 'latest', mode: 'prefill' } },
          { id: 'changed', type: 'yesno', label: 'Did the system change significantly this year (acquisitions, retirements)?' },
          { id: 'changes', type: 'textarea', label: 'Describe the changes', visibleIf: 'answers.changed = true', required: true },
        ] },
        { id: 'leaks', title: 'Leaks repaired', items: [
          { id: 'leakTable', type: 'table', label: 'Hazardous leaks repaired by cause', columns: [
            { id: 'cause', label: 'Cause', type: 'select', options: [{ value: 'corrosion', label: 'Corrosion' }, { value: 'natural', label: 'Natural forces' }, { value: 'excavation', label: 'Excavation' }, { value: 'other', label: 'Other' }] },
            { id: 'mains', label: 'Mains', type: 'number' }, { id: 'services', label: 'Services', type: 'number' }] },
          { id: 'leakFile', type: 'file', label: 'Leak repair records (optional)', multiple: true },
        ] },
      ],
      outputs: [{ id: 'summary', type: 'pdf', name: '{{job.jobNo}} annual report data', saveToJob: true, template: '# Annual report data\n\nMiles of main: **{{fmt answers.mainMiles 1}}**\\\nServices: **{{fmt answers.services}}**\n\n{{#if answers.changed}}Changes: {{answers.changes}}{{/if}}\n\n| Cause | Mains | Services |\n|---|---|---|\n{{#each answers.leakTable}}| {{this.cause}} | {{this.mains}} | {{this.services}} |\n{{/each}}' }],
    },
  };
}

const DOC_REQUEST: WorkflowDoc = {
  key: 'document-request', name: 'Document request', taskTypes: sample(['DATA']), description: 'Asks the client for a list of documents (files).',
  definition: {
    schema: SCHEMA, kind: 'file_request', activityType: 'client_files', title: 'Documents needed', dueDays: 14,
    tickler: { clientEveryDays: 7, clientMax: 3, rcpAfterDays: 14, rcpEveryDays: 7, rcpRoles: ['project_manager'] },
    sections: [{ id: 'docs', title: 'Please upload', items: [
      { id: 'intro', type: 'info', label: 'Upload each document below. If a document does not exist, say so in the comment.' },
      { id: 'doc1', type: 'file', label: 'Current plan / procedure manual', multiple: true },
      { id: 'doc2', type: 'file', label: 'Records requested in the e-mail', multiple: true },
      { id: 'comment', type: 'textarea', label: 'Comments' },
    ] }],
    outputs: [],
  },
};

const REVIEW: WorkflowDoc = {
  key: 'draft-review', name: 'Draft for client review', taskTypes: sample(['REVIEW']), description: 'Sends a draft for review; the client approves it or returns changes.',
  definition: {
    schema: SCHEMA, kind: 'review', activityType: 'review', title: 'Please review the draft', dueDays: 10,
    tickler: { clientEveryDays: 5, clientMax: 2, rcpAfterDays: 10, rcpEveryDays: 5, rcpRoles: ['project_manager'] },
    sections: [{ id: 'review', title: 'Your review', items: [
      { id: 'decision', type: 'select', label: 'Your decision', required: true, options: [{ value: 'approved', label: 'Approved as is' }, { value: 'changes', label: 'Changes needed (see comments / returned file)' }] },
      { id: 'comments', type: 'textarea', label: 'Comments', visibleIf: 'answers.decision = "changes"' },
      { id: 'returned', type: 'file', label: 'Returned file with your changes', visibleIf: 'answers.decision = "changes"', multiple: true },
    ] }],
    outputs: [],
  },
};

export const SEED_WORKFLOWS: WorkflowDoc[] = [OPS_REQUIREMENTS, sampleWorkflowDoc(), DOC_REQUEST, REVIEW];

export async function seedWorkflows() {
  for (const w of SEED_WORKFLOWS) {
    if (await db('workflows').where({ key: w.key }).first()) continue;
    const id = await insertId('workflows', { key: w.key, name: w.name, kind: w.definition.kind, description: w.description ?? null, archived: false, created_at: new Date() });
    await insertId('workflow_versions', { workflow_id: id, version_no: 1, status: 'published', definition_json: JSON.stringify(w.definition), change_note: 'Installed with RCPortal', saved_at: new Date(), published_at: new Date() });
    for (const t of w.taskTypes) await db('workflow_task_types').insert({ workflow_id: id, task_type: t });
  }
}
