import { useEffect, useState } from 'react';
import { api } from '../api';
import type { WsDefinition, WsItem } from './WorksheetForm';

const ITEM_TYPES: [string, string][] = [['text', 'Short text'], ['textarea', 'Long text'], ['number', 'Number'], ['currency', 'Amount ($)'], ['date', 'Date'], ['email', 'E-mail'], ['select', 'Choose one'], ['multiselect', 'Choose several'], ['yesno', 'Yes / No'], ['file', 'File upload'], ['table', 'Table'], ['info', 'Information text']];
const COL_TYPES = ['text', 'number', 'date', 'select', 'yesno'];
const KINDS: [string, string][] = [['worksheet', 'Worksheet (questions and data)'], ['file_request', 'File request'], ['review', 'Client review'], ['deliverable', 'Deliverable'], ['checklist', 'Checklist']];
const ACT_TYPES = ['worksheet', 'client_files', 'review', 'changes', 'deliverable', 'prior_versions', 'links', 'logged_action', 'note', 'request'];
const ROLES = ['project_manager', 'director', 'executive', 'opportunity_team', 'creator'];
const OUT_TYPES: [string, string][] = [['docx', 'Word'], ['pdf', 'PDF'], ['xlsx', 'Excel'], ['data', 'Data table (Excel)']];

const slug = (s: string, taken: string[]) => {
  let b = (s || 'q').replace(/[^A-Za-z0-9]+(.)?/g, (_m, c) => (c ? c.toUpperCase() : '')).replace(/^[^A-Za-z]+/, '').slice(0, 40) || 'q';
  b = b[0].toLowerCase() + b.slice(1);
  let x = b, n = 2;
  while (taken.includes(x)) x = `${b}${n++}`;
  return x;
};
const move = <T,>(a: T[], i: number, d: number) => { const b = [...a]; const j = i + d; if (j < 0 || j >= b.length) return b; [b[i], b[j]] = [b[j], b[i]]; return b; };
const optsText = (o?: { value: string; label: string }[]) => (o || []).map((x) => (x.value === x.label ? x.label : `${x.value}=${x.label}`)).join('\n');
const parseOpts = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const i = l.indexOf('='); return i > 0 ? { value: l.slice(0, i).trim(), label: l.slice(i + 1).trim() } : { value: l, label: l }; });

/**
 * Editor for a workflow definition – used for workflow templates (full: settings, reminders, outputs) and for a single
 * worksheet before it is sent (requirement 23: questions only).
 */
export function DefinitionEditor({ def, onChange, full }: { def: WsDefinition; onChange: (d: WsDefinition) => void; full?: boolean }) {
  const [tab, setTab] = useState<'questions' | 'settings' | 'outputs' | 'json'>('questions');
  const [phmsaFields, setPhmsaFields] = useState<any[]>([]);
  useEffect(() => { api.get('/api/workflows/phmsa-fields').then(setPhmsaFields).catch(() => setPhmsaFields([])); }, []);
  const ids = def.sections.flatMap((s) => [s.id, ...s.items.map((i) => i.id)]);
  const setSection = (k: number, v: any) => onChange({ ...def, sections: def.sections.map((s, x) => (x === k ? { ...s, ...v } : s)) });
  const setItem = (k: number, j: number, v: Partial<WsItem>) => setSection(k, { items: def.sections[k].items.map((i, x) => (x === j ? { ...i, ...v } : i)) });
  return (
    <div>
      <div className="tabs">
        <button className={tab === 'questions' ? 'active' : ''} onClick={() => setTab('questions')}>Questions</button>
        {full && <button className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}>Settings &amp; reminders</button>}
        {full && <button className={tab === 'outputs' ? 'active' : ''} onClick={() => setTab('outputs')}>Outputs</button>}
        <button className={tab === 'json' ? 'active' : ''} onClick={() => setTab('json')}>Advanced (JSON)</button>
      </div>
      {tab === 'questions' && <div>
        <div className="stack">
          <div><label>Title</label><input value={def.title} onChange={(e) => onChange({ ...def, title: e.target.value })} /></div>
          <div><label>Instructions to the recipient (Markdown)</label><textarea value={def.instructions || ''} onChange={(e) => onChange({ ...def, instructions: e.target.value })} rows={3} /></div>
        </div>
        {def.sections.map((s, k) => (
          <div key={k} className="def-section">
            <div className="row">
              <input value={s.title} onChange={(e) => setSection(k, { title: e.target.value })} aria-label="Section title" className="grow" style={{ width: 'auto', fontWeight: 600 }} />
              <button className="small" onClick={() => onChange({ ...def, sections: move(def.sections, k, -1) })} aria-label="Move up">↑</button>
              <button className="small" onClick={() => onChange({ ...def, sections: move(def.sections, k, 1) })} aria-label="Move down">↓</button>
              <button className="small danger" onClick={() => confirm('Remove this section and its questions?') && onChange({ ...def, sections: def.sections.filter((_, x) => x !== k) })}>Remove</button>
            </div>
            <details className="small" style={{ margin: '.4rem 0' }}><summary>Description and condition</summary>
              <textarea value={s.description || ''} placeholder="Description (Markdown)" onChange={(e) => setSection(k, { description: e.target.value || undefined })} rows={2} />
              <input value={s.visibleIf || ''} placeholder='Show only when (JSONata), e.g. answers.hasMaps = true' onChange={(e) => setSection(k, { visibleIf: e.target.value || undefined })} className="mono" />
            </details>
            {s.items.map((i, j) => <ItemEditor key={j} item={i} onChange={(v) => setItem(k, j, v)} phmsaFields={phmsaFields}
              onRemove={() => setSection(k, { items: s.items.filter((_, x) => x !== j) })} onMove={(d) => setSection(k, { items: move(s.items, j, d) })} />)}
            <button className="small" onClick={() => setSection(k, { items: [...s.items, { id: slug('question', ids), type: 'text', label: 'New question' }] })}>+ Question</button>
          </div>
        ))}
        <button onClick={() => onChange({ ...def, sections: [...def.sections, { id: slug('section', ids), title: 'New section', items: [] }] })}>+ Section</button>
      </div>}
      {tab === 'settings' && full && <Settings def={def} onChange={onChange} />}
      {tab === 'outputs' && full && <Outputs def={def} onChange={onChange} />}
      {tab === 'json' && <JsonTab def={def} onChange={onChange} />}
    </div>
  );
}

function ItemEditor({ item: i, onChange, onRemove, onMove, phmsaFields }: { item: WsItem; onChange: (v: Partial<WsItem>) => void; onRemove: () => void; onMove: (d: number) => void; phmsaFields: any[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`def-item ${i.rcpOnly ? 'rcp-only' : ''}`}>
      <div className="row">
        <select value={i.type} onChange={(e) => onChange({ type: e.target.value })} style={{ width: 160 }} aria-label="Type">{ITEM_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <input value={i.label} onChange={(e) => onChange({ label: e.target.value })} className="grow" style={{ width: 'auto' }} aria-label="Question" />
        {i.type !== 'info' && <label className="row small" style={{ fontWeight: 400 }}><input type="checkbox" checked={!!i.required} onChange={(e) => onChange({ required: e.target.checked || undefined })} />required</label>}
        <button className="small" onClick={() => setOpen(!open)}>{open ? 'Less' : 'More'}</button>
        <button className="small" onClick={() => onMove(-1)} aria-label="Move up">↑</button>
        <button className="small" onClick={() => onMove(1)} aria-label="Move down">↓</button>
        <button className="small danger" onClick={onRemove} aria-label="Remove">✕</button>
      </div>
      {(i.type === 'select' || i.type === 'multiselect') && <div style={{ marginTop: '.4rem' }}><label className="small">Choices (one per line; value=label optional)</label><textarea rows={3} value={optsText(i.options)} onChange={(e) => onChange({ options: parseOpts(e.target.value) })} /></div>}
      {i.type === 'table' && <ColumnsEditor item={i} onChange={onChange} />}
      {open && <div className="grid2" style={{ marginTop: '.5rem' }}>
        <div><label className="small">Id (used in conditions and templates)</label><input className="mono" value={i.id} onChange={(e) => onChange({ id: e.target.value.replace(/[^A-Za-z0-9_]/g, '') })} /></div>
        <div><label className="small">Help text</label><input value={i.help || ''} onChange={(e) => onChange({ help: e.target.value || undefined })} /></div>
        <div><label className="small">Show only when (JSONata)</label><input className="mono" value={i.visibleIf || ''} onChange={(e) => onChange({ visibleIf: e.target.value || undefined })} placeholder='answers.other = "yes"' /></div>
        <div><label className="small">Starting value (JSONata)</label><input className="mono" value={i.default || ''} onChange={(e) => onChange({ default: e.target.value || undefined })} placeholder="job.customerName" /></div>
        {i.type === 'file' && <label className="row small" style={{ fontWeight: 400 }}><input type="checkbox" checked={!!i.multiple} onChange={(e) => onChange({ multiple: e.target.checked || undefined })} />several files</label>}
        <label className="row small" style={{ fontWeight: 400 }}><input type="checkbox" checked={!!i.rcpOnly} onChange={(e) => onChange({ rcpOnly: e.target.checked || undefined })} />RCP only (internal; never sent)</label>
        {i.type !== 'info' && i.type !== 'file' && i.type !== 'table' && <PhmsaPicker value={i.phmsa} onChange={(p) => onChange({ phmsa: p })} fields={phmsaFields} />}
      </div>}
    </div>
  );
}

function ColumnsEditor({ item: i, onChange }: { item: WsItem; onChange: (v: Partial<WsItem>) => void }) {
  const cols = i.columns || [];
  const set = (k: number, v: any) => onChange({ columns: cols.map((c, x) => (x === k ? { ...c, ...v } : c)) });
  return (
    <div style={{ marginTop: '.4rem' }}><label className="small">Columns</label>
      {cols.map((c, k) => <div key={k} className="row" style={{ marginBottom: '.3rem' }}>
        <input value={c.label} onChange={(e) => set(k, { label: e.target.value })} className="grow" style={{ width: 'auto' }} aria-label="Column" />
        <select value={c.type} onChange={(e) => set(k, { type: e.target.value })} style={{ width: 110 }}>{COL_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
        {c.type === 'select' && <input value={(c.options || []).map((o) => o.label).join(', ')} placeholder="choices, comma separated" onChange={(e) => set(k, { options: e.target.value.split(',').map((s) => s.trim()).filter(Boolean).map((s) => ({ value: s, label: s })) })} style={{ width: 220 }} />}
        <label className="row small" style={{ fontWeight: 400 }}><input type="checkbox" checked={!!c.required} onChange={(e) => set(k, { required: e.target.checked || undefined })} />req.</label>
        <button className="small danger" onClick={() => onChange({ columns: cols.filter((_, x) => x !== k) })}>✕</button>
      </div>)}
      <button className="small" onClick={() => onChange({ columns: [...cols, { id: slug('col', cols.map((c) => c.id)), label: 'Column', type: 'text' }] })}>+ Column</button>
    </div>
  );
}

/** Map a question to a PHMSA report value (requirement 6: workflow items can map to PHMSA data). */
function PhmsaPicker({ value, onChange, fields }: { value?: WsItem['phmsa']; onChange: (v: WsItem['phmsa'] | undefined) => void; fields: any[] }) {
  const ds = fields.find((d) => d.dataset === (value?.dataset || 'gd_annual')) || fields[0];
  if (!fields.length) return <div className="small muted">PHMSA mapping: PHMSA data is not loaded.</div>;
  return (
    <div style={{ gridColumn: '1 / -1' }}><label className="small">PHMSA value</label>
      <div className="row">
        <select value={value ? value.dataset : ''} onChange={(e) => onChange(e.target.value ? { dataset: e.target.value, field: '', year: 'latest', mode: 'prefill' } : undefined)} style={{ width: 220 }}><option value="">— none —</option>{fields.map((d) => <option key={d.dataset} value={d.dataset}>{d.label}</option>)}</select>
        {value && <>
          <select value={value.field} onChange={(e) => onChange({ ...value, field: e.target.value })} style={{ width: 280 }}><option value="">Field…</option>{(ds?.fields || []).map((f: any) => <option key={f.name} value={f.name}>{f.label} ({f.name})</option>)}</select>
          <select value={String(value.year ?? 'latest')} onChange={(e) => onChange({ ...value, year: /^\d+$/.test(e.target.value) ? Number(e.target.value) : e.target.value })} style={{ width: 120 }}><option value="latest">latest year</option><option value="previous">previous year</option>{Array.from({ length: 15 }, (_, k) => new Date().getFullYear() - 1 - k).map((y) => <option key={y} value={y}>{y}</option>)}</select>
          <select value={value.mode || 'prefill'} onChange={(e) => onChange({ ...value, mode: e.target.value })} style={{ width: 150 }}><option value="prefill">fill in the answer</option><option value="reference">show for reference</option></select>
        </>}
      </div>
    </div>
  );
}

function Settings({ def, onChange }: { def: WsDefinition; onChange: (d: WsDefinition) => void }) {
  const t = def.tickler || {};
  const setT = (k: string, v: any) => onChange({ ...def, tickler: { ...t, [k]: v === '' || v === null ? undefined : v } });
  const num = (v: string) => (v === '' ? '' : Math.max(0, Number(v)));
  return (
    <div className="stack">
      <div className="grid2">
        <div><label>Kind</label><select value={def.kind} onChange={(e) => onChange({ ...def, kind: e.target.value })}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
        <div><label>Activity type created</label><select value={def.activityType} onChange={(e) => onChange({ ...def, activityType: e.target.value })}>{ACT_TYPES.map((v) => <option key={v}>{v}</option>)}</select></div>
        <div><label>Days to respond (default)</label><input type="number" min={1} value={def.dueDays ?? ''} onChange={(e) => onChange({ ...def, dueDays: e.target.value ? Number(e.target.value) : undefined })} /></div>
        <div><label>Description</label><input value={def.description || ''} onChange={(e) => onChange({ ...def, description: e.target.value || undefined })} /></div>
      </div>
      <h3>Reminders (ticklers)</h3>
      <div className="grid2">
        <div><label>Remind the client every … days</label><input type="number" min={0} value={t.clientEveryDays ?? ''} onChange={(e) => setT('clientEveryDays', num(e.target.value))} /></div>
        <div><label>… at most … times</label><input type="number" min={0} value={t.clientMax ?? ''} onChange={(e) => setT('clientMax', num(e.target.value))} /></div>
        <div><label>Alert RCP when outstanding … days</label><input type="number" min={0} value={t.rcpAfterDays ?? ''} onChange={(e) => setT('rcpAfterDays', num(e.target.value))} /></div>
        <div><label>… and again every … days</label><input type="number" min={0} value={t.rcpEveryDays ?? ''} onChange={(e) => setT('rcpEveryDays', num(e.target.value))} /></div>
      </div>
      <div><label>RCP people to alert</label><div className="row">{ROLES.map((r) => <label key={r} className="row small" style={{ fontWeight: 400 }}><input type="checkbox" checked={(t.rcpRoles || []).includes(r)} onChange={(e) => setT('rcpRoles', e.target.checked ? [...(t.rcpRoles || []), r] : (t.rcpRoles || []).filter((x: string) => x !== r))} />{r.replace('_', ' ')}</label>)}</div></div>
    </div>
  );
}

function Outputs({ def, onChange }: { def: WsDefinition; onChange: (d: WsDefinition) => void }) {
  const outs: any[] = def.outputs || [];
  const set = (k: number, v: any) => onChange({ ...def, outputs: outs.map((o, x) => (x === k ? { ...o, ...v } : o)) });
  return (
    <div className="stack">
      <p className="small muted">Outputs are optional. They are produced when RCP approves a submitted worksheet (and can be previewed). Word/PDF use a Markdown + Handlebars template over answers, job, worksheet, today and phmsa – empty lists every question and answer.</p>
      {outs.map((o, k) => (
        <div key={k} className="def-section">
          <div className="row">
            <select value={o.type} onChange={(e) => set(k, { type: e.target.value })} style={{ width: 170 }}>{OUT_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            <input value={o.name} onChange={(e) => set(k, { name: e.target.value })} className="grow mono" style={{ width: 'auto' }} placeholder="{{job.jobNo}} Data request" aria-label="File name" />
            <label className="row small" style={{ fontWeight: 400 }}><input type="checkbox" checked={!!o.saveToJob} onChange={(e) => set(k, { saveToJob: e.target.checked })} />save to the job folder</label>
            <button className="small danger" onClick={() => onChange({ ...def, outputs: outs.filter((_, x) => x !== k) })}>✕</button>
          </div>
          {(o.type === 'docx' || o.type === 'pdf') && <>
            <input value={o.title || ''} onChange={(e) => set(k, { title: e.target.value || undefined })} placeholder="Document title" style={{ marginTop: '.4rem' }} />
            <textarea className="mono" rows={8} value={o.template || ''} onChange={(e) => set(k, { template: e.target.value || undefined })} placeholder={'# {{job.customerName}}\n\nMiles of main: {{answers.mainMiles}}'} style={{ marginTop: '.4rem' }} />
          </>}
        </div>
      ))}
      <button onClick={() => onChange({ ...def, outputs: [...outs, { id: slug('output', outs.map((o) => o.id)), type: 'docx', name: '{{job.jobNo}} {{worksheet.title}}', saveToJob: true }] })}>+ Output</button>
    </div>
  );
}

function JsonTab({ def, onChange }: { def: WsDefinition; onChange: (d: WsDefinition) => void }) {
  const [text, setText] = useState(JSON.stringify(def, null, 2));
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="stack">
      <textarea className="mono" rows={24} value={text} onChange={(e) => setText(e.target.value)} />
      {err && <div className="alert err">{err}</div>}
      <button onClick={() => { try { onChange(JSON.parse(text)); setErr(null); } catch (e: any) { setErr(e.message); } }}>Apply JSON</button>
    </div>
  );
}
