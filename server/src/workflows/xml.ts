import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import { Column, Definition, Item, Option, Output, PhmsaMap, SCHEMA, Section } from './definition.js';

/**
 * Workflow XML (requirement 6g): the same content as the JSON definition, in a format people and other AI systems
 * can read and write. One <workflow> element; see docs/help/workflow-xml.md and the AI instruction guide.
 */
export interface WorkflowDoc { key: string; name: string; description?: string; taskTypes: string[]; definition: Definition }

const A = '@_';
const attrs = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== false).map(([k, v]) => [A + k, Array.isArray(v) ? v.join(',') : String(v)]));
const text = (v?: string) => (v ? { '#text': v } : undefined);
const phmsaX = (m?: PhmsaMap) => (m ? attrs({ dataset: m.dataset, field: m.field, year: m.year, mode: m.mode }) : undefined);
const optsX = (o?: Option[]) => (o?.length ? o.map((x) => ({ ...attrs({ value: x.value }), '#text': x.label })) : undefined);

export function toXml(w: WorkflowDoc): string {
  const d = w.definition;
  const obj = {
    '?xml': { [A + 'version']: '1.0', [A + 'encoding']: 'UTF-8' },
    workflow: {
      ...attrs({ schema: SCHEMA, key: w.key, name: w.name, kind: d.kind, activityType: d.activityType, dueDays: d.dueDays }),
      title: d.title,
      description: text(d.description || w.description),
      instructions: d.instructions ? { __cdata: d.instructions } : undefined,
      taskTypes: w.taskTypes.length ? { taskType: w.taskTypes } : undefined,
      tickler: d.tickler ? attrs({ ...d.tickler, rcpRoles: d.tickler.rcpRoles }) : undefined,
      section: d.sections.map((s) => ({
        ...attrs({ id: s.id, title: s.title }),
        description: text(s.description),
        visibleIf: text(s.visibleIf),
        item: s.items.map((i) => ({
          ...attrs({ id: i.id, type: i.type, label: i.label, required: i.required, rcpOnly: i.rcpOnly, multiple: i.multiple, minRows: i.minRows, maxRows: i.maxRows }),
          help: text(i.help), visibleIf: text(i.visibleIf), default: text(i.default),
          option: optsX(i.options),
          column: i.columns?.map((c) => ({ ...attrs({ id: c.id, label: c.label, type: c.type, required: c.required }), option: optsX(c.options), phmsa: phmsaX(c.phmsa) })),
          phmsa: phmsaX(i.phmsa),
        })),
      })),
      output: (d.outputs || []).map((o) => ({ ...attrs({ id: o.id, type: o.type, name: o.name, title: o.title, saveToJob: o.saveToJob }), template: o.template ? { __cdata: o.template } : undefined })),
    },
  };
  return new XMLBuilder({ ignoreAttributes: false, attributeNamePrefix: A, format: true, cdataPropName: '__cdata', suppressEmptyNode: true, suppressBooleanAttributes: false }).build(obj);
}

const ARRAYS = new Set(['section', 'item', 'option', 'column', 'output', 'taskType']);
const b = (v: unknown) => (v === undefined ? undefined : /^(true|1|yes)$/i.test(String(v)));
const n = (v: unknown) => (v === undefined || v === '' ? undefined : Number(v));
const s = (v: unknown): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'object') { const o: any = v; return o.__cdata ?? o['#text'] ?? undefined; }
  return String(v);
};
const phmsaP = (x: any): PhmsaMap | undefined => (x ? { dataset: x[A + 'dataset'], field: x[A + 'field'], year: x[A + 'year'] === undefined ? undefined : /^\d+$/.test(x[A + 'year']) ? Number(x[A + 'year']) : x[A + 'year'], mode: x[A + 'mode'] } : undefined);
const optsP = (a: any[] | undefined): Option[] | undefined => (a?.length ? a.map((o) => ({ value: String(o[A + 'value'] ?? s(o) ?? ''), label: String(s(o) ?? o[A + 'value'] ?? '') })) : undefined);
const clean = <T extends object>(o: T): T => JSON.parse(JSON.stringify(o));

export function fromXml(xml: string): WorkflowDoc {
  const p = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: A, cdataPropName: '__cdata', parseTagValue: false, parseAttributeValue: false, trimValues: true, isArray: (name) => ARRAYS.has(name), processEntities: true });
  let doc: any;
  try { doc = p.parse(xml); } catch (e: any) { throw new Error(`The XML could not be read: ${e.message}`); }
  const w = doc?.workflow;
  if (!w) throw new Error('The XML has no <workflow> element.');
  const tk = w.tickler;
  const definition: Definition = clean({
    schema: w[A + 'schema'] || SCHEMA,
    kind: w[A + 'kind'],
    title: s(w.title) || w[A + 'name'],
    description: s(w.description),
    instructions: s(w.instructions),
    activityType: w[A + 'activityType'],
    dueDays: n(w[A + 'dueDays']),
    tickler: tk ? { clientEveryDays: n(tk[A + 'clientEveryDays']), clientMax: n(tk[A + 'clientMax']), rcpAfterDays: n(tk[A + 'rcpAfterDays']), rcpEveryDays: n(tk[A + 'rcpEveryDays']), rcpRoles: tk[A + 'rcpRoles'] ? String(tk[A + 'rcpRoles']).split(',').map((x) => x.trim()).filter(Boolean) as any : undefined } : undefined,
    sections: (w.section || []).map((sec: any): Section => ({
      id: sec[A + 'id'], title: sec[A + 'title'], description: s(sec.description), visibleIf: s(sec.visibleIf),
      items: (sec.item || []).map((i: any): Item => ({
        id: i[A + 'id'], type: i[A + 'type'], label: i[A + 'label'], required: b(i[A + 'required']), rcpOnly: b(i[A + 'rcpOnly']), multiple: b(i[A + 'multiple']),
        minRows: n(i[A + 'minRows']), maxRows: n(i[A + 'maxRows']), help: s(i.help), visibleIf: s(i.visibleIf), default: s(i.default),
        options: optsP(i.option), phmsa: phmsaP(i.phmsa),
        columns: i.column?.map((c: any): Column => ({ id: c[A + 'id'], label: c[A + 'label'], type: c[A + 'type'], required: b(c[A + 'required']), options: optsP(c.option), phmsa: phmsaP(c.phmsa) })),
      })),
    })),
    outputs: (w.output || []).map((o: any): Output => ({ id: o[A + 'id'], type: o[A + 'type'], name: o[A + 'name'], title: o[A + 'title'], saveToJob: b(o[A + 'saveToJob']), template: s(o.template) })),
  });
  return { key: String(w[A + 'key'] || '').trim(), name: String(w[A + 'name'] || definition.title || '').trim(), description: definition.description, taskTypes: (w.taskTypes?.taskType || []).map(String), definition };
}
