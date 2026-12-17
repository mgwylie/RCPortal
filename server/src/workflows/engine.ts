import ExcelJS from 'exceljs';
import { cd } from '../phmsa/bridge.js';
import { allItems, Definition, Issue, Item, Output, validateStructure } from './definition.js';

/**
 * Runs workflow definitions with CrawfishDimple's engine (one codebase): JSONata expressions (engine/expr),
 * Handlebars templates (engine/template) and the Markdown → Word/PDF renderer (engine/render).
 */
const engine = async () => ({
  expr: await cd<any>('engine/expr.js'),
  template: await cd<any>('engine/template.js'),
  render: await cd<any>('engine/render.js'),
});

export async function validateDefinition(d: any): Promise<Issue[]> {
  const issues = validateStructure(d);
  if (issues.length) return issues;
  const { expr, template } = await engine();
  const def = d as Definition;
  def.sections.forEach((s, si) => {
    if (s.visibleIf) { const e = expr.validateExpr(s.visibleIf); if (e) issues.push({ path: `sections[${si}].visibleIf`, message: e }); }
    s.items.forEach((it, ii) => {
      for (const k of ['visibleIf', 'default'] as const) {
        const src = it[k];
        if (src) { const e = expr.validateExpr(src); if (e) issues.push({ path: `sections[${si}].items[${ii}].${k}`, message: e }); }
      }
    });
  });
  (def.outputs || []).forEach((o, oi) => {
    for (const k of ['name', 'template', 'title'] as const) {
      const src = o[k];
      if (src) { const e = template.validateTemplate(src); if (e) issues.push({ path: `outputs[${oi}].${k}`, message: e }); }
    }
  });
  return issues;
}

export interface Ctx { answers: Record<string, any>; job: Record<string, any>; phmsa?: Record<string, any>; worksheet?: Record<string, any>; today?: string }

/** The sections and items shown for the current answers (visibleIf) – used by the form, the checks and the outputs. */
export async function visibility(def: Definition, ctx: Ctx, includeRcpOnly: boolean) {
  const { expr } = await engine();
  const input = { answers: ctx.answers, job: ctx.job, phmsa: ctx.phmsa ?? {} };
  const sections: { id: string; items: string[] }[] = [];
  for (const s of def.sections) {
    if (s.visibleIf && !(await safeBool(expr, s.visibleIf, input))) continue;
    const items: string[] = [];
    for (const it of s.items) {
      if (it.rcpOnly && !includeRcpOnly) continue;
      if (it.visibleIf && !(await safeBool(expr, it.visibleIf, input))) continue;
      items.push(it.id);
    }
    sections.push({ id: s.id, items });
  }
  return sections;
}
async function safeBool(expr: any, src: string, input: unknown) {
  try { return !!(await expr.evaluate(src, input)); } catch { return true; } // a broken condition never hides a question
}

const empty = (v: any) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

/** Required visible items without an answer (client items only: RCP-only items do not block a client's submission). */
export async function missingRequired(def: Definition, ctx: Ctx): Promise<string[]> {
  const vis = new Set((await visibility(def, ctx, false)).flatMap((s) => s.items));
  return allItems(def).filter((i) => i.required && vis.has(i.id) && i.type !== 'info' && (i.type === 'table' ? !(Array.isArray(ctx.answers[i.id]) && ctx.answers[i.id].length) : empty(ctx.answers[i.id]))).map((i) => i.label);
}

/** Starting answers: PHMSA prefill values and default expressions. */
export async function initialAnswers(def: Definition, ctx: Omit<Ctx, 'answers'>): Promise<Record<string, any>> {
  const { expr } = await engine();
  const out: Record<string, any> = {};
  for (const it of allItems(def)) {
    if (it.phmsa && (it.phmsa.mode ?? 'prefill') === 'prefill') {
      const v = ctx.phmsa?.[phmsaKey(it.phmsa)];
      if (v !== undefined && v !== null && v !== '') out[it.id] = v;
    }
    if (out[it.id] === undefined && it.default) {
      try { const v = await expr.evaluate(it.default, { answers: out, job: ctx.job, phmsa: ctx.phmsa ?? {} }); if (v !== undefined) out[it.id] = v; } catch { /* ignore */ }
    }
  }
  return out;
}
export const phmsaKey = (m: { dataset: string; field: string; year?: unknown }) => `${m.dataset}.${m.field}.${m.year ?? 'latest'}`;

// ------------------------------------------------------------------ outputs
const fmt = (it: Item, v: any): string => {
  if (empty(v)) return '—';
  if (it.type === 'yesno') return v === true || v === 'yes' ? 'Yes' : v === false || v === 'no' ? 'No' : String(v);
  if (it.type === 'select') return it.options?.find((o) => o.value === String(v))?.label ?? String(v);
  if (it.type === 'multiselect') return (Array.isArray(v) ? v : [v]).map((x) => it.options?.find((o) => o.value === String(x))?.label ?? String(x)).join(', ');
  if (it.type === 'file') return (Array.isArray(v) ? v : [v]).map((f: any) => f?.name ?? String(f)).join(', ');
  if (it.type === 'currency') return Number(v).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  return String(v).replace(/\|/g, '/');
};
const cell = (v: any) => (empty(v) ? '' : String(v).replace(/\|/g, '/').replace(/\n/g, ' '));

/** Markdown of every visible question and its answer (the default Word/PDF content). */
export async function answersMarkdown(def: Definition, ctx: Ctx, includeRcpOnly: boolean) {
  const vis = await visibility(def, ctx, includeRcpOnly);
  const parts: string[] = [];
  for (const sv of vis) {
    const s = def.sections.find((x) => x.id === sv.id)!;
    parts.push(`## ${s.title}`);
    for (const it of s.items.filter((i) => sv.items.includes(i.id))) {
      if (it.type === 'info') continue;
      const v = ctx.answers[it.id];
      if (it.type === 'table') {
        const rows: any[] = Array.isArray(v) ? v : [];
        parts.push(`**${it.label}**`);
        if (!rows.length) { parts.push('—'); continue; }
        parts.push(`| ${it.columns!.map((c) => c.label).join(' | ')} |`, `| ${it.columns!.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${it.columns!.map((c) => cell(r?.[c.id])).join(' | ')} |`));
      } else parts.push(`**${it.label}**\\ \n${fmt(it, v)}`);
    }
  }
  return parts.join('\n\n');
}

export interface RenderedOutput { output: Output; fileName: string; data: Buffer; contentType: string }

export async function renderOutputs(def: Definition, ctx: Ctx, stamp: string): Promise<RenderedOutput[]> {
  const { template, render } = await engine();
  const tctx = { ...ctx, today: ctx.today ?? new Date().toISOString().slice(0, 10) };
  const out: RenderedOutput[] = [];
  for (const o of def.outputs || []) {
    const base = template.render(o.name, tctx).replace(/[\\/:*?"<>|]+/g, ' ').trim() || o.id;
    const title = o.title ? template.render(o.title, tctx) : def.title;
    if (o.type === 'docx' || o.type === 'pdf') {
      const md = o.template ? template.render(o.template, tctx) : await answersMarkdown(def, tctx, false);
      const input = { title, subtitle: `${ctx.job.jobNo ?? ''} ${ctx.job.description ?? ''}\n${ctx.job.customerName ?? ''}`.trim(), stamp, sections: [{ nodeId: o.id, heading: '', level: 1, markdown: md, pageBreakBefore: false }] };
      const data = o.type === 'docx' ? await render.renderDocx(input) : await render.renderPdf(input);
      out.push({ output: o, fileName: `${base}.${o.type}`, data: Buffer.from(data), contentType: o.type === 'docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'application/pdf' });
    } else if (o.type === 'xlsx' || o.type === 'data') {
      out.push({ output: o, fileName: `${base}.xlsx`, data: await workbook(def, tctx), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    }
  }
  return out;
}

/** Excel: one "Answers" sheet and one sheet per table item (requirement 6c – data tables / Excel). */
export async function workbook(def: Definition, ctx: Ctx): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Answers');
  ws.columns = [{ header: 'Section', key: 's', width: 28 }, { header: 'Item', key: 'id', width: 18 }, { header: 'Question', key: 'q', width: 60 }, { header: 'Answer', key: 'a', width: 60 }];
  ws.getRow(1).font = { bold: true };
  const vis = new Set((await visibility(def, ctx, false)).flatMap((s) => s.items));
  for (const s of def.sections) for (const it of s.items) {
    if (!vis.has(it.id) || it.type === 'info') continue;
    if (it.type === 'table') {
      const rows: any[] = Array.isArray(ctx.answers[it.id]) ? ctx.answers[it.id] : [];
      ws.addRow({ s: s.title, id: it.id, q: it.label, a: `${rows.length} row(s) – sheet "${it.id}"` });
      const t = wb.addWorksheet(it.id.slice(0, 31));
      t.columns = it.columns!.map((c) => ({ header: c.label, key: c.id, width: 20 }));
      t.getRow(1).font = { bold: true };
      rows.forEach((r) => t.addRow(Object.fromEntries(it.columns!.map((c) => [c.id, c.type === 'number' && !empty(r?.[c.id]) ? Number(r[c.id]) : r?.[c.id] ?? '']))));
    } else ws.addRow({ s: s.title, id: it.id, q: it.label, a: fmt(it, ctx.answers[it.id]) });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
