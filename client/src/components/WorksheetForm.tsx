import { useEffect, useRef, useState } from 'react';
import { Markdown } from '@cd/components/ui';
import { Status } from '../pages/Jobs';

export interface WsItem { id: string; type: string; label: string; help?: string; required?: boolean; options?: { value: string; label: string }[]; columns?: { id: string; label: string; type: string; options?: { value: string; label: string }[]; required?: boolean }[]; minRows?: number; maxRows?: number; multiple?: boolean; rcpOnly?: boolean; phmsa?: { dataset: string; field: string; year?: any; mode?: string }; visibleIf?: string; default?: string }
export interface WsSection { id: string; title: string; description?: string; visibleIf?: string; items: WsItem[] }
export interface WsDefinition { title: string; instructions?: string; sections: WsSection[]; [k: string]: any }
type Visible = { id: string; items: string[] }[] | null;

const phmsaKey = (m: { dataset: string; field: string; year?: any }) => `${m.dataset}.${m.field}.${m.year ?? 'latest'}`;

/**
 * A worksheet as the recipient fills it in (also RCP's view). Answers save automatically; conditions (visibleIf) are
 * evaluated by the server, which returns the visible sections and items.
 */
export function WorksheetForm({ def, answers: initial, phmsa, staged, readOnly, save, visibility, upload, rcpView }: {
  def: WsDefinition; answers: Record<string, any>; phmsa?: Record<string, any>; staged?: any[]; readOnly?: boolean; rcpView?: boolean;
  save: (changed: Record<string, any>) => Promise<{ answers: Record<string, any>; visible?: Visible }>;
  visibility: (answers: Record<string, any>) => Promise<Visible>;
  upload: (itemId: string, files: FileList) => Promise<void>;
}) {
  const [answers, setAnswers] = useState<Record<string, any>>(initial || {});
  const [visible, setVisible] = useState<Visible>(null);
  const [state, setState] = useState<'saved' | 'saving' | 'dirty' | 'error'>('saved');
  const pending = useRef<Record<string, any>>({});
  const timer = useRef<any>(null);
  useEffect(() => { visibility(answers).then(setVisible).catch(() => setVisible(null)); }, []);
  const flush = async () => {
    const changed = pending.current; pending.current = {};
    if (!Object.keys(changed).length) return;
    setState('saving');
    try {
      const r = await save(changed);
      setVisible(r.visible ?? (await visibility(r.answers)));
      setState(Object.keys(pending.current).length ? 'dirty' : 'saved');
    } catch { pending.current = { ...changed, ...pending.current }; setState('error'); }
  };
  const set = (id: string, v: any) => {
    setAnswers((a) => ({ ...a, [id]: v }));
    pending.current[id] = v; setState('dirty');
    clearTimeout(timer.current); timer.current = setTimeout(flush, 900);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const isVisible = (s: string, i?: string) => !visible || visible.some((v) => v.id === s && (!i || v.items.includes(i)));
  return (
    <div>
      {def.instructions && <div className="alert info"><Markdown text={def.instructions} /></div>}
      {!readOnly && <div className="small muted" aria-live="polite" style={{ textAlign: 'right' }}>{state === 'saving' ? 'Saving…' : state === 'dirty' ? 'Unsaved changes…' : state === 'error' ? <span className="err-text">Not saved – check your connection <button className="link small" onClick={flush}>retry</button></span> : 'All changes saved'}</div>}
      {def.sections.filter((s) => isVisible(s.id)).map((s) => (
        <section key={s.id} className="ws-section">
          <h2>{s.title}</h2>
          {s.description && <Markdown text={s.description} className="muted" />}
          {s.items.filter((i) => isVisible(s.id, i.id)).map((i) => (
            <div key={i.id} className={`ws-item ${i.rcpOnly ? 'rcp-item rcp-only' : ''}`}>
              {i.type === 'info' ? <Markdown text={i.label} /> : <>
                <label htmlFor={`q-${i.id}`}>{i.label}{i.required && <span className="req-star" aria-label="required">*</span>}{i.rcpOnly && <span className="badge rcp-only-badge" style={{ marginLeft: 6 }}>RCP only</span>}</label>
                {i.help && <div className="help">{i.help}</div>}
                {i.phmsa && phmsa && phmsa[phmsaKey(i.phmsa)] !== undefined && <div className="help">PHMSA ({i.phmsa.field}, {String(i.phmsa.year ?? 'latest')}): <strong>{String(phmsa[phmsaKey(i.phmsa)] ?? '–')}</strong></div>}
                <Field item={i} value={answers[i.id]} onChange={(v) => set(i.id, v)} readOnly={readOnly || (!!i.rcpOnly && !rcpView)} staged={(staged || []).filter((x) => x.item === i.id || x.worksheetItem === i.id)} upload={(f) => upload(i.id, f)} />
              </>}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

function Field({ item: i, value, onChange, readOnly, staged, upload }: { item: WsItem; value: any; onChange: (v: any) => void; readOnly?: boolean; staged: any[]; upload: (f: FileList) => Promise<void> }) {
  const id = `q-${i.id}`;
  const [busy, setBusy] = useState(false);
  switch (i.type) {
    case 'textarea': return <textarea id={id} value={value ?? ''} disabled={readOnly} onChange={(e) => onChange(e.target.value)} rows={4} />;
    case 'number': case 'currency': return <input id={id} type="number" step="any" value={value ?? ''} disabled={readOnly} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} style={{ maxWidth: 240 }} />;
    case 'date': return <input id={id} type="date" value={value ?? ''} disabled={readOnly} onChange={(e) => onChange(e.target.value || null)} style={{ maxWidth: 200 }} />;
    case 'email': return <input id={id} type="email" value={value ?? ''} disabled={readOnly} onChange={(e) => onChange(e.target.value)} />;
    case 'select': return <select id={id} value={value ?? ''} disabled={readOnly} onChange={(e) => onChange(e.target.value || null)}><option value="">Choose…</option>{(i.options || []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
    case 'multiselect': {
      const v: string[] = Array.isArray(value) ? value : [];
      return <div>{(i.options || []).map((o) => <label key={o.value} className="row" style={{ fontWeight: 400 }}><input type="checkbox" disabled={readOnly} checked={v.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...v, o.value] : v.filter((x) => x !== o.value))} />{o.label}</label>)}</div>;
    }
    case 'yesno': return <div className="row" role="radiogroup" id={id}>{[[true, 'Yes'], [false, 'No']].map(([b, l]) => <label key={String(b)} className="row" style={{ fontWeight: 400 }}><input type="radio" disabled={readOnly} checked={value === b} onChange={() => onChange(b)} />{l as string}</label>)}</div>;
    case 'table': {
      const rows: any[] = Array.isArray(value) ? value : [];
      const cols = i.columns || [];
      const setCell = (r: number, c: string, v: any) => onChange(rows.map((x, k) => (k === r ? { ...x, [c]: v } : x)));
      return (
        <div className="ws-table"><table className="t"><thead><tr>{cols.map((c) => <th key={c.id}>{c.label}{c.required && <span className="req-star">*</span>}</th>)}<th /></tr></thead><tbody>
          {rows.map((r, k) => <tr key={k}>{cols.map((c) => <td key={c.id}>
            {c.type === 'select' ? <select disabled={readOnly} value={r[c.id] ?? ''} onChange={(e) => setCell(k, c.id, e.target.value)}><option value="" />{(c.options || []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
              : c.type === 'yesno' ? <select disabled={readOnly} value={r[c.id] ?? ''} onChange={(e) => setCell(k, c.id, e.target.value)}><option value="" /><option value="yes">Yes</option><option value="no">No</option></select>
              : <input disabled={readOnly} type={c.type === 'number' ? 'number' : c.type === 'date' ? 'date' : 'text'} value={r[c.id] ?? ''} onChange={(e) => setCell(k, c.id, e.target.value)} aria-label={c.label} />}
          </td>)}<td>{!readOnly && <button className="small" aria-label="Remove row" onClick={() => onChange(rows.filter((_, x) => x !== k))}>✕</button>}</td></tr>)}
        </tbody></table>{!readOnly && (!i.maxRows || rows.length < i.maxRows) && <button className="small" onClick={() => onChange([...rows, {}])}>+ Add row</button>}</div>
      );
    }
    case 'file': {
      const files: any[] = Array.isArray(value) ? value : [];
      return (
        <div>
          {files.map((f, k) => { const s = staged.find((x) => x.id === f.stagedId); return <div key={k} className="small">📎 {f.name} {s && <Status s={s.status === 'pending' ? s.scanStatus === 'clean' ? 'received' : s.scanStatus : s.status} />}</div>; })}
          {!readOnly && <input id={id} type="file" multiple={i.multiple} disabled={busy} onChange={async (e) => { if (e.target.files?.length) { setBusy(true); try { await upload(e.target.files); } finally { setBusy(false); e.target.value = ''; } } }} />}
          {busy && <span className="small muted">Uploading…</span>}
        </div>
      );
    }
    default: return <input id={id} value={value ?? ''} disabled={readOnly} onChange={(e) => onChange(e.target.value)} />;
  }
}
