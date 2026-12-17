/**
 * Workflow template definition (requirement 6). Deliberately simpler than CrawfishDimple's flow-chart workflows: a
 * workflow is a list of sections and items (questions / data requests / file requests / tables), with optional
 * visibility conditions, PHMSA field mappings, reminder ("tickler") rules and outputs (Word, PDF, Excel, data tables).
 * Expressions are JSONata and text templates Handlebars + Markdown – CrawfishDimple's engine, so both systems share one
 * expression language and one Word/PDF renderer.
 */
export const SCHEMA = 'rcportal.workflow/1';
export const KINDS = ['worksheet', 'file_request', 'review', 'deliverable', 'checklist'] as const;
export type Kind = typeof KINDS[number];
export const ITEM_TYPES = ['text', 'textarea', 'number', 'currency', 'date', 'email', 'select', 'multiselect', 'yesno', 'file', 'table', 'info'] as const;
export type ItemType = typeof ITEM_TYPES[number];
export const COLUMN_TYPES = ['text', 'number', 'date', 'select', 'yesno'] as const;
export const OUTPUT_TYPES = ['docx', 'pdf', 'xlsx', 'data'] as const;
export const ROLES = ['project_manager', 'director', 'executive', 'opportunity_team', 'creator'] as const;
/** Activity types (requirement 5). */
export const ACTIVITY_TYPES = ['worksheet', 'client_files', 'review', 'changes', 'deliverable', 'prior_versions', 'links', 'logged_action', 'note', 'request'] as const;

export interface PhmsaMap {
  /** CrawfishDimple dataset key: gd_annual (gas distribution annual), gt_annual, hl_annual, … */
  dataset: string;
  /** Field (column) name of the PHMSA report, e.g. MMILES_TOTAL or PARTB_TOTAL_MILES. */
  field: string;
  /** Report year: 'latest' (default), 'previous' or a year. */
  year?: 'latest' | 'previous' | number;
  /** prefill = the answer starts with the PHMSA value; reference = the value is shown next to the answer. */
  mode?: 'prefill' | 'reference';
}
export interface Column { id: string; label: string; type: typeof COLUMN_TYPES[number]; options?: Option[]; required?: boolean; phmsa?: PhmsaMap }
export interface Option { value: string; label: string }
export interface Item {
  id: string; type: ItemType; label: string; help?: string; required?: boolean;
  options?: Option[]; columns?: Column[]; minRows?: number; maxRows?: number;
  /** JSONata over { answers, job } – the item is shown when true. */
  visibleIf?: string;
  /** JSONata over { answers, job, phmsa } giving the starting value. */
  default?: string;
  phmsa?: PhmsaMap;
  /** file items: more than one file. */
  multiple?: boolean;
  /** rcpOnly items are seen and filled by RCP only (internal notes on a worksheet). */
  rcpOnly?: boolean;
}
export interface Section { id: string; title: string; description?: string; visibleIf?: string; items: Item[] }
export interface Tickler {
  /** Remind the recipients every N days after sending while not submitted … */
  clientEveryDays?: number;
  /** … at most this many times. */
  clientMax?: number;
  /** Alert RCP when still outstanding this many days after sending … */
  rcpAfterDays?: number;
  /** … and again every N days. */
  rcpEveryDays?: number;
  rcpRoles?: typeof ROLES[number][];
}
export interface Output {
  id: string; type: typeof OUTPUT_TYPES[number];
  /** File name (Handlebars), e.g. "{{job.jobNo}} Data request {{date today}}". */
  name: string;
  title?: string;
  /** docx/pdf: Markdown + Handlebars over { answers, job, worksheet, today, phmsa }. Empty = all questions and answers. */
  template?: string;
  /** Save the output into the job's SharePoint folder when the worksheet is approved. */
  saveToJob?: boolean;
}
export interface Definition {
  schema: string;
  kind: Kind;
  title: string;
  description?: string;
  /** Markdown shown to the recipient at the top of the worksheet and in the e-mail. */
  instructions?: string;
  activityType: typeof ACTIVITY_TYPES[number];
  dueDays?: number;
  tickler?: Tickler;
  sections: Section[];
  outputs?: Output[];
}

const ID = /^[A-Za-z][A-Za-z0-9_]{0,59}$/;

export interface Issue { path: string; message: string }

/** Structural validation (the expression/template checks are in engine.ts, which loads the shared engine). */
export function validateStructure(d: any): Issue[] {
  const issues: Issue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  if (!d || typeof d !== 'object') return [{ path: '', message: 'The definition must be an object' }];
  if (d.schema !== SCHEMA) add('schema', `schema must be "${SCHEMA}"`);
  if (!KINDS.includes(d.kind)) add('kind', `kind must be one of ${KINDS.join(', ')}`);
  if (!String(d.title || '').trim()) add('title', 'title is required');
  if (!ACTIVITY_TYPES.includes(d.activityType)) add('activityType', `activityType must be one of ${ACTIVITY_TYPES.join(', ')}`);
  if (d.dueDays !== undefined && !(Number.isInteger(d.dueDays) && d.dueDays >= 0 && d.dueDays <= 365)) add('dueDays', 'dueDays must be a whole number of days (0–365)');
  const t = d.tickler;
  if (t) {
    for (const k of ['clientEveryDays', 'clientMax', 'rcpAfterDays', 'rcpEveryDays']) if (t[k] !== undefined && !(Number.isInteger(t[k]) && t[k] >= 0 && t[k] <= 365)) add(`tickler.${k}`, `${k} must be a whole number (0–365)`);
    for (const r of t.rcpRoles || []) if (!ROLES.includes(r)) add('tickler.rcpRoles', `unknown role "${r}" (${ROLES.join(', ')})`);
  }
  if (!Array.isArray(d.sections) || !d.sections.length) add('sections', 'at least one section is required');
  const ids = new Set<string>();
  (d.sections || []).forEach((s: any, si: number) => {
    const sp = `sections[${si}]`;
    if (!ID.test(s?.id || '')) add(`${sp}.id`, 'section id: a letter, then letters, digits or _');
    if (!String(s?.title || '').trim()) add(`${sp}.title`, 'section title is required');
    if (!Array.isArray(s?.items)) { add(`${sp}.items`, 'items must be a list'); return; }
    s.items.forEach((it: any, ii: number) => {
      const p = `${sp}.items[${ii}]`;
      if (!ID.test(it?.id || '')) add(`${p}.id`, 'item id: a letter, then letters, digits or _');
      else if (ids.has(it.id)) add(`${p}.id`, `duplicate item id "${it.id}"`);
      else ids.add(it.id);
      if (!ITEM_TYPES.includes(it?.type)) add(`${p}.type`, `type must be one of ${ITEM_TYPES.join(', ')}`);
      if (!String(it?.label || '').trim()) add(`${p}.label`, 'label is required');
      if ((it.type === 'select' || it.type === 'multiselect') && !(Array.isArray(it.options) && it.options.length)) add(`${p}.options`, 'a select needs options');
      if (it.type === 'table') {
        if (!(Array.isArray(it.columns) && it.columns.length)) add(`${p}.columns`, 'a table needs columns');
        const cids = new Set<string>();
        (it.columns || []).forEach((c: any, ci: number) => {
          if (!ID.test(c?.id || '') || cids.has(c.id)) add(`${p}.columns[${ci}].id`, 'column ids must be unique identifiers');
          cids.add(c?.id);
          if (!COLUMN_TYPES.includes(c?.type)) add(`${p}.columns[${ci}].type`, `column type must be one of ${COLUMN_TYPES.join(', ')}`);
          if (c?.phmsa) checkPhmsa(c.phmsa, `${p}.columns[${ci}].phmsa`, add);
        });
      }
      if (it.phmsa) checkPhmsa(it.phmsa, `${p}.phmsa`, add);
    });
  });
  const oids = new Set<string>();
  (d.outputs || []).forEach((o: any, oi: number) => {
    const p = `outputs[${oi}]`;
    if (!ID.test(o?.id || '') || oids.has(o.id)) add(`${p}.id`, 'output ids must be unique identifiers');
    oids.add(o?.id);
    if (!OUTPUT_TYPES.includes(o?.type)) add(`${p}.type`, `type must be one of ${OUTPUT_TYPES.join(', ')}`);
    if (!String(o?.name || '').trim()) add(`${p}.name`, 'file name is required');
  });
  return issues;
}

function checkPhmsa(m: any, p: string, add: (p: string, m: string) => void) {
  if (!/^[a-z_]+$/.test(m?.dataset || '')) add(`${p}.dataset`, 'PHMSA dataset key required (e.g. gd_annual)');
  if (!/^[A-Za-z0-9_]+$/.test(m?.field || '')) add(`${p}.field`, 'PHMSA field name required');
  if (m.year !== undefined && !(m.year === 'latest' || m.year === 'previous' || Number.isInteger(m.year))) add(`${p}.year`, 'year: latest, previous or a year');
  if (m.mode !== undefined && !['prefill', 'reference'].includes(m.mode)) add(`${p}.mode`, 'mode: prefill or reference');
}

export const allItems = (d: Definition) => d.sections.flatMap((s) => s.items.map((i) => ({ ...i, section: s })));

export function blankDefinition(kind: Kind = 'worksheet', title = 'New workflow'): Definition {
  return {
    schema: SCHEMA, kind, title, activityType: kind === 'worksheet' ? 'worksheet' : kind === 'file_request' ? 'client_files' : kind === 'review' ? 'review' : kind === 'deliverable' ? 'deliverable' : 'request',
    dueDays: 14, tickler: { clientEveryDays: 7, clientMax: 3, rcpAfterDays: 10, rcpEveryDays: 7, rcpRoles: ['project_manager'] },
    sections: [{ id: 'main', title: 'Information requested', items: [{ id: 'q1', type: 'textarea', label: 'Question', required: true }] }],
    outputs: [],
  };
}
