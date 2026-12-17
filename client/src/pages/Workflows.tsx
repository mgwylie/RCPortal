import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Modal, useAction } from '@cd/components/ui';
import { api, fmtDateTime } from '../api';
import { useMe } from '../App';
import { DefinitionEditor } from '../components/DefinitionEditor';

const download = async (url: string, name: string, body?: any) => {
  const r = await fetch(url, { method: body ? 'POST' : 'GET', headers: { 'X-Requested-With': 'RCPortal', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  const href = URL.createObjectURL(await r.blob());
  const a = document.createElement('a'); a.href = href; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(href), 60000);
};

/** Workflow templates (requirement 6): several kinds at once, attached to task line types, versioned, XML in and out. */
export function Workflows() {
  const { me } = useMe();
  const admin = me.user.isAdmin;
  const nav = useNavigate();
  const { busy, run } = useAction();
  const [rows, setRows] = useState<any[] | null>(null);
  const [archived, setArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const [guide, setGuide] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const load = () => api.get(`/api/workflows${archived ? '?archived=1' : ''}`).then(setRows);
  useEffect(() => { load(); }, [archived]);
  const importXml = (f: File | undefined) => f && run(async () => {
    const r = await fetch('/api/workflows/import', { method: 'POST', headers: { 'X-Requested-With': 'RCPortal', 'Content-Type': 'application/xml' }, body: await f.text(), credentials: 'same-origin' });
    const j = await r.json(); if (!r.ok) throw new Error(j.error + (Array.isArray(j.details) ? ': ' + j.details.map((x: any) => `${x.path} ${x.message}`).join('; ') : ''));
    nav(`/workflows/${j.id}`);
  }, 'Imported as a draft');
  return (
    <div className="card">
      <div className="row between">
        <h1 style={{ margin: 0 }}>Workflows</h1>
        <div className="row">
          <button onClick={() => setGuide(true)}>AI guide…</button>
          {admin && <><button onClick={() => file.current?.click()} disabled={busy}>Import XML</button><input ref={file} type="file" accept=".xml" hidden onChange={(e) => importXml(e.target.files?.[0])} />
            <button className="primary" onClick={() => setCreating(true)}>New workflow</button></>}
        </div>
      </div>
      <p className="muted small">Workflows create activities such as worksheet requests on a job. Choose one on a job with “New request from workflow”. {admin ? '' : 'Administrators edit workflows.'}</p>
      <label className="row small" style={{ fontWeight: 400 }}><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> show archived</label>
      {!rows ? 'Loading…' : <table className="t"><thead><tr><th>Workflow</th><th>Kind</th><th>Task line types</th><th>Version</th><th>Used</th></tr></thead><tbody>
        {rows.map((w) => <tr key={w.id}><td><Link to={`/workflows/${w.id}`}>{w.name}</Link>{w.archived && <span className="badge">archived</span>}<div className="small muted">{w.description}</div></td><td>{w.kind}</td><td className="small">{w.taskTypes.join(', ') || <span className="muted">any</span>}</td>
          <td>{w.publishedVersion ? `v${w.publishedVersion}` : <span className="badge warn">not published</span>}{w.hasDraft && w.publishedVersion && <span className="badge warn" style={{ marginLeft: 4 }}>draft</span>}</td><td>{w.used || ''}</td></tr>)}
      </tbody></table>}
      {creating && <NewWorkflow onClose={() => setCreating(false)} />}
      {guide && <GuideModal workflows={rows || []} onClose={() => setGuide(false)} />}
    </div>
  );
}

function NewWorkflow({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const { busy, run } = useAction();
  const [name, setName] = useState('');
  const [kind, setKind] = useState('worksheet');
  const key = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  return (
    <Modal title="New workflow" onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={busy || key.length < 2} onClick={() => run(async () => { const r = await api.post('/api/workflows', { name, key, kind }); nav(`/workflows/${r.id}`); })}>Create</button></>}>
      <div className="stack">
        <div><label>Name</label><input value={name} onChange={(e) => setName(e.target.value)} autoFocus /><div className="small muted mono">key: {key}</div></div>
        <div><label>Kind</label><select value={kind} onChange={(e) => setKind(e.target.value)}><option value="worksheet">Worksheet (questions and data)</option><option value="file_request">File request</option><option value="review">Client review</option><option value="deliverable">Deliverable</option><option value="checklist">Checklist</option></select></div>
      </div>
    </Modal>
  );
}

/** "Smart export": a Markdown guide an AI assistant follows to write or change a workflow as importable XML. */
function GuideModal({ workflows, onClose }: { workflows: any[]; onClose: () => void }) {
  const { busy, run } = useAction();
  const [wf, setWf] = useState<number | ''>('');
  const [request, setRequest] = useState('');
  return (
    <Modal title="AI instruction guide" onClose={onClose} footer={<><button onClick={onClose}>Close</button><button className="primary" disabled={busy} onClick={() => run(() => download('/api/workflows/ai-guide', 'workflow-ai-guide.md', { workflowId: wf || undefined, request: request || undefined }))}>Download guide</button></>}>
      <div className="stack">
        <p className="small">Give the downloaded guide to an AI assistant (with your worksheet templates, if any). It explains the workflow format, the PHMSA fields and the XML to produce. Import the XML it writes with “Import XML”.</p>
        <div><label>Start from an existing workflow (optional)</label><select value={wf} onChange={(e) => setWf(Number(e.target.value) || '')}><option value="">— a new workflow —</option>{workflows.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
        <div><label>What should the workflow do? (optional)</label><textarea rows={4} value={request} onChange={(e) => setRequest(e.target.value)} placeholder="e.g. Annual data request for gas distribution DIMP updates: miles of main by material, leaks by cause, …" /></div>
      </div>
    </Modal>
  );
}

export function WorkflowEdit() {
  const { id = '' } = useParams();
  const { me } = useMe();
  const admin = me.user.isAdmin;
  const { busy, run } = useAction();
  const [w, setW] = useState<any>(null);
  const [def, setDef] = useState<any>(null);
  const [types, setTypes] = useState<string[]>([]);
  const [allTypes, setAllTypes] = useState<{ code: string; name: string }[]>([]);
  const [issues, setIssues] = useState<any[]>([]);
  const [dirty, setDirty] = useState(false);
  const load = () => api.get(`/api/workflows/${id}`).then((x) => { setW(x); setDef(x.definition); setTypes(x.taskTypes); setDirty(false); });
  useEffect(() => { load(); api.get('/api/workflows/task-types').then(setAllTypes); }, [id]);
  if (!w || !def) return <div className="muted">Loading…</div>;
  const save = () => run(async () => {
    try { await api.put(`/api/workflows/${id}`, { name: w.workflow.name, description: w.workflow.description, definition: def, taskTypes: types }); setIssues([]); await load(); }
    catch (e: any) { if (Array.isArray(e.details)) setIssues(e.details); throw e; }
  }, 'Draft saved');
  return (
    <div className="stack">
      <div className="crumbs small"><Link to="/workflows">Workflows</Link> ›</div>
      <div className="card">
        <div className="row between">
          <div>{admin ? <input value={w.workflow.name} onChange={(e) => { setW({ ...w, workflow: { ...w.workflow, name: e.target.value } }); setDirty(true); }} style={{ fontSize: '1.3rem', fontWeight: 700 }} /> : <h1>{w.workflow.name}</h1>}
            <div className="small muted mono">{w.workflow.key} · {w.publishedVersion ? `published v${w.publishedVersion}` : 'not published'}{w.draftId ? ' · editing the draft' : ''}</div></div>
          <div className="row">
            <button onClick={() => run(() => download(`/api/workflows/${id}/xml`, `${w.workflow.key}.workflow.xml`))}>Export XML</button>
            {admin && <>
              <button disabled={busy} onClick={save}>{dirty ? 'Save draft*' : 'Save draft'}</button>
              <button className="primary" disabled={busy || dirty || !w.draftId} title={dirty ? 'Save first' : ''} onClick={() => run(async () => { const note = prompt('What changed? (version note)') ?? undefined; await api.post(`/api/workflows/${id}/publish`, { changeNote: note }); await load(); }, 'Published')}>Publish</button>
              {w.draftId && w.publishedVersion && <button className="small" onClick={() => confirm('Discard the draft?') && run(async () => { await api.del(`/api/workflows/${id}/draft`); await load(); })}>Discard draft</button>}
              <button className="small" onClick={() => run(async () => { await api.post(`/api/workflows/${id}/archive`, { archived: !w.workflow.archived }); await load(); })}>{w.workflow.archived ? 'Restore' : 'Archive'}</button>
            </>}
          </div>
        </div>
        <div style={{ marginTop: '.75rem' }}><label>Sub-services (task line types) this workflow is suggested for</label>
          <div className="row">{[...new Set([...allTypes.map((a) => a.code), ...types])].map((t) => <label key={t} className="row small" style={{ fontWeight: 400 }} title={t}><input type="checkbox" disabled={!admin} checked={types.includes(t)} onChange={(e) => { setTypes(e.target.checked ? [...types, t] : types.filter((x) => x !== t)); setDirty(true); }} />{t}{allTypes.find((a) => a.code === t)?.name ? ` – ${allTypes.find((a) => a.code === t)!.name}` : ''}</label>)}
            {admin && <input placeholder="add a sub-service code" style={{ width: 140 }} onKeyDown={(e) => { const v = (e.target as HTMLInputElement).value.trim(); if (e.key === 'Enter' && v) { setTypes([...types, v]); (e.target as HTMLInputElement).value = ''; setDirty(true); } }} />}</div></div>
      </div>
      {issues.length > 0 && <div className="alert err"><strong>Problems:</strong><ul>{issues.map((i, k) => <li key={k}><span className="mono">{i.path}</span>: {i.message}</li>)}</ul></div>}
      <div className="card">{admin ? <DefinitionEditor full def={def} onChange={(d) => { setDef(d); setDirty(true); }} /> : <pre className="mono" style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(def, null, 2)}</pre>}</div>
      <div className="card"><h2 style={{ marginTop: 0 }}>Versions</h2>
        <table className="t"><tbody>{w.versions.map((v: any) => <tr key={v.id}><td>{v.version_no ? `v${v.version_no}` : 'draft'}</td><td>{v.status}</td><td className="small">{fmtDateTime(v.published_at || v.saved_at)}</td><td className="small">{v.change_note}</td></tr>)}</tbody></table></div>
    </div>
  );
}
