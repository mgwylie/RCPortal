import { useEffect, useMemo, useState } from 'react';
import { Link, NavLink, useNavigate, useParams } from 'react-router-dom';
import { Modal, useAction } from '@cd/components/ui';
import { api, fmtDate, fmtDateTime, TYPE_LABEL } from '../api';
import { useMe } from '../App';
import type { Activity } from '../types';
import { Status } from './Jobs';
import { JobFiles, StagedUploads } from './JobFiles';

const ROLE: Record<string, string> = { project_manager: 'Project Manager', director: 'Director', executive: 'Executive', opportunity_team: 'Opportunity team' };

export function JobPage() {
  const { jobNo = '', tab = 'activities' } = useParams();
  const { me } = useMe();
  const [job, setJob] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.get(`/api/jobs/${encodeURIComponent(jobNo)}`).then(setJob).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [jobNo]);
  if (err) return <div className="alert err">{err}</div>;
  if (!job) return <div className="muted">Loading…</div>;
  const rcp = job.access.mode === 'rcp';
  const base = `/jobs/${encodeURIComponent(jobNo)}`;
  return (
    <div>
      <div className="crumbs small"><Link to="/">{rcp ? 'My jobs' : 'Your projects'}</Link> ›</div>
      <div className="row between">
        <div><h1 style={{ marginBottom: 0 }}>{job.jobNo} · {job.description}</h1><div className="muted">{job.customerName}{job.corporationName && job.corporationName !== job.customerName ? ` (${job.corporationName})` : ''}</div></div>
        {rcp && job.access.roles?.length > 0 && <div className="small muted">Your role: {job.access.roles.map((r: string) => ROLE[r] || r).join(', ')}</div>}
      </div>
      <nav className="tabs">
        <NavLink to={base} end>Activities</NavLink>
        {rcp && <NavLink to={`${base}/files`}>Files</NavLink>}
        {rcp && <NavLink to={`${base}/uploads`}>Uploads to approve</NavLink>}
        {rcp && <NavLink to={`${base}/contacts`}>Client contacts</NavLink>}
        {(rcp || job.phmsaOperatorIds.length > 0) && <NavLink to={`${base}/phmsa`}>PHMSA</NavLink>}
        {rcp && <NavLink to={`${base}/team`}>Job &amp; team</NavLink>}
      </nav>
      {tab === 'activities' && <Activities job={job} />}
      {tab === 'files' && rcp && <JobFiles job={job} />}
      {tab === 'uploads' && rcp && <StagedUploads job={job} />}
      {tab === 'contacts' && rcp && <Contacts job={job} />}
      {tab === 'phmsa' && <JobPhmsa job={job} reload={load} />}
      {tab === 'team' && rcp && <Team job={job} isAdmin={me.user.isAdmin} />}
    </div>
  );
}

function Activities({ job }: { job: any }) {
  const rcp = job.access.mode === 'rcp';
  const [rows, setRows] = useState<Activity[] | null>(null);
  const [show, setShow] = useState<'open' | 'all'>('open');
  const [adding, setAdding] = useState<null | 'activity' | 'worksheet'>(null);
  const load = () => api.get(`/api/jobs/${encodeURIComponent(job.jobNo)}/activities`).then(setRows);
  useEffect(() => { load(); }, [job.jobNo]);
  const groups = useMemo(() => {
    const list = (rows || []).filter((a) => show === 'all' || !['completed', 'cancelled', 'approved'].includes(a.status));
    const byTask = new Map<string, Activity[]>();
    for (const a of list) { const k = a.scope === 'customer' ? '~customer' : a.taskNo || '~job'; byTask.set(k, [...(byTask.get(k) || []), a]); }
    const label = (k: string) => k === '~job' ? 'General (whole job)' : k === '~customer' ? `Shared with other jobs of ${job.corporationName || job.customerName}` : `${k} ${job.tasks.find((t: any) => t.taskNo === k)?.description || ''}`;
    return [...byTask.entries()].sort(([a], [b]) => (a.startsWith('~') ? 1 : 0) - (b.startsWith('~') ? 1 : 0) || a.localeCompare(b)).map(([k, v]) => ({ key: k, label: label(k), items: v }));
  }, [rows, show, job]);
  return (
    <div className="card">
      <div className="row between">
        <div className="row">
          <button className={`small ${show === 'open' ? 'primary' : ''}`} onClick={() => setShow('open')}>Open</button>
          <button className={`small ${show === 'all' ? 'primary' : ''}`} onClick={() => setShow('all')}>All</button>
        </div>
        {rcp && <div className="row"><button className="primary" onClick={() => setAdding('worksheet')}>New request from workflow</button><button onClick={() => setAdding('activity')}>New activity / note</button></div>}
      </div>
      {!rows ? <p className="muted">Loading…</p> : !groups.length ? <p className="muted">{show === 'open' ? 'Nothing open.' : 'No activities yet.'}</p> : groups.map((g) => (
        <div key={g.key}>
          <h3>{g.label}</h3>
          {g.items.map((a) => (
            <Link key={a.id} to={`/jobs/${encodeURIComponent(job.jobNo)}/activities/${a.id}`} className={`act-row ${a.rcpOnly ? 'rcp-only' : ''}`} style={{ textDecoration: 'none', color: 'inherit' }}>
              <div><strong>{a.title}</strong> {a.rcpOnly && <span className="badge rcp-only-badge">RCP only</span>}
                <div className="meta">{TYPE_LABEL[a.type] || a.type}{a.createdBy ? ` · ${a.createdBy}` : ''} · {fmtDateTime(a.updatedAt || a.createdAt)}{a.files ? ` · ${a.files} file(s)` : ''}</div></div>
              <div style={{ textAlign: 'right' }}><Status s={a.status} />{a.dueDate && <div className="meta">due {fmtDate(a.dueDate)}</div>}</div>
            </Link>
          ))}
        </div>
      ))}
      {adding === 'activity' && <NewActivity job={job} onClose={() => setAdding(null)} onDone={load} />}
      {adding === 'worksheet' && <NewWorksheet job={job} onClose={() => setAdding(null)} />}
    </div>
  );
}

function NewActivity({ job, onClose, onDone }: { job: any; onClose: () => void; onDone: () => void }) {
  const nav = useNavigate();
  const { busy, run } = useAction();
  const [f, setF] = useState<any>({ type: 'note', title: '', body: '', taskNo: '', rcpOnly: false, dueDate: '', customer: false, jobNos: [] as string[] });
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  const save = () => run(async () => {
    const r = await api.post(`/api/jobs/${encodeURIComponent(job.jobNo)}/activities`, { ...f, scope: f.customer ? 'customer' : undefined, taskNo: f.taskNo || null, dueDate: f.dueDate || null });
    onDone(); onClose(); nav(`/jobs/${encodeURIComponent(job.jobNo)}/activities/${r.id}`);
  });
  return (
    <Modal title="New activity" onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !f.title.trim()} onClick={save}>Create</button></>}>
      <div className="stack">
        <div className="grid2">
          <div><label>Type</label><select value={f.type} onChange={(e) => set('type', e.target.value)}>{Object.entries(TYPE_LABEL).filter(([k]) => k !== 'worksheet').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          <div><label>Task</label><select value={f.taskNo} onChange={(e) => set('taskNo', e.target.value)}><option value="">General (whole job)</option>{job.tasks.map((t: any) => <option key={t.taskNo} value={t.taskNo}>{t.taskNo} {t.description}</option>)}</select></div>
        </div>
        <div><label>Title</label><input value={f.title} onChange={(e) => set('title', e.target.value)} autoFocus /></div>
        <div><label>{f.type === 'note' ? 'Note' : 'Description'} (Markdown)</label><textarea value={f.body} onChange={(e) => set('body', e.target.value)} rows={5} /></div>
        {f.type !== 'note' && f.type !== 'logged_action' && <div><label>Due date</label><input type="date" value={f.dueDate} onChange={(e) => set('dueDate', e.target.value)} style={{ width: 200 }} /></div>}
        <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" checked={f.rcpOnly} onChange={(e) => set('rcpOnly', e.target.checked)} /> RCP only – hidden from the client</label>
        {job.relatedJobs?.length > 0 && <>
          <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" checked={f.customer} onChange={(e) => set('customer', e.target.checked)} /> Shared with other jobs of {job.corporationName || job.customerName}</label>
          {f.customer && <div className="stack small">{job.relatedJobs.map((j: any) => <label key={j.jobNo} className="row" style={{ fontWeight: 400 }}><input type="checkbox" checked={f.jobNos.includes(j.jobNo)} onChange={(e) => set('jobNos', e.target.checked ? [...f.jobNos, j.jobNo] : f.jobNos.filter((x: string) => x !== j.jobNo))} />{j.jobNo} {j.description}</label>)}</div>}
        </>}
      </div>
    </Modal>
  );
}

function NewWorksheet({ job, onClose }: { job: any; onClose: () => void }) {
  const nav = useNavigate();
  const { busy, run } = useAction();
  const [taskNo, setTaskNo] = useState('');
  const [wfs, setWfs] = useState<any[]>([]);
  const [wf, setWf] = useState<number | ''>('');
  const [title, setTitle] = useState('');
  const [rcpOnly, setRcpOnly] = useState(false);
  useEffect(() => { api.get(`/api/jobs/${encodeURIComponent(job.jobNo)}/workflow-choices${taskNo ? `?taskNo=${encodeURIComponent(taskNo)}` : ''}`).then(setWfs); }, [taskNo]);
  const create = () => run(async () => {
    const r = await api.post(`/api/jobs/${encodeURIComponent(job.jobNo)}/worksheets`, { workflowId: wf, taskNo: taskNo || null, title: title || undefined, rcpOnly });
    nav(`/jobs/${encodeURIComponent(job.jobNo)}/activities/${r.activityId}`);
  });
  return (
    <Modal title="New request from a workflow" onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !wf} onClick={create}>Create draft</button></>}>
      <div className="stack">
        <div><label>Task</label><select value={taskNo} onChange={(e) => setTaskNo(e.target.value)}><option value="">General (whole job)</option>{job.tasks.map((t: any) => <option key={t.taskNo} value={t.taskNo}>{t.taskNo} {t.description}{t.taskType ? ` [${t.taskType}]` : ''}</option>)}</select></div>
        <div><label>Workflow</label><select value={wf} onChange={(e) => setWf(Number(e.target.value) || '')}><option value="">Choose…</option>
          {wfs.some((w) => w.suggested) && <optgroup label="For this task type">{wfs.filter((w) => w.suggested).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</optgroup>}
          <optgroup label="All workflows">{wfs.filter((w) => !w.suggested).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</optgroup></select>
          {wf && <p className="small muted">{wfs.find((w) => w.id === wf)?.description}</p>}</div>
        <div><label>Title (optional)</label><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="The workflow's title" /></div>
        <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" checked={rcpOnly} onChange={(e) => setRcpOnly(e.target.checked)} /> RCP only (an internal checklist – never sent to the client)</label>
        <p className="small muted">The request is created as a draft with any PHMSA values filled in. You can edit its questions before you send it.</p>
      </div>
    </Modal>
  );
}

function Contacts({ job }: { job: any }) {
  const { run } = useAction();
  const [rows, setRows] = useState<any[] | null>(null);
  const load = (fresh = false) => api.get(`/api/jobs/${encodeURIComponent(job.jobNo)}/contacts${fresh ? '?fresh=1' : ''}`).then(setRows);
  useEffect(() => { load(); }, [job.jobNo]);
  const toggle = (c: any) => run(async () => { await api.put(`/api/jobs/${encodeURIComponent(job.jobNo)}/contacts/${encodeURIComponent(c.contactNo)}`, { enabled: !c.portalAccess }); await load(); }, c.portalAccess ? 'Portal access turned off' : 'Portal access turned on');
  return (
    <div className="card">
      <div className="row between"><p className="muted" style={{ margin: 0 }}>The job's contacts come from Navision (opportunity and job contacts). Turn portal access on for each person who should use the portal.</p><button className="small" onClick={() => load(true)}>Refresh from Navision</button></div>
      {!rows ? 'Loading…' : !rows.length ? <p className="muted">No contacts on this job in Navision.</p> : (
        <table className="t"><thead><tr><th>Contact</th><th>E-mail</th><th>Company</th><th>Last sign-in</th><th>Portal access</th></tr></thead><tbody>
          {rows.map((c) => <tr key={c.contactNo}><td>{c.name}<div className="small muted">{c.contactNo}{c.jobTitle ? ` · ${c.jobTitle}` : ''}</div></td><td>{c.email || <span className="warn-text">no e-mail</span>}</td><td>{c.companyName}</td><td className="small">{fmtDateTime(c.lastSignIn)}</td>
            <td><button className={`small ${c.portalAccess ? 'primary' : ''}`} disabled={!c.email} onClick={() => toggle(c)}>{c.portalAccess ? 'On' : 'Off'}</button>{!c.explicit && <span className="small muted"> (default)</span>}</td></tr>)}
        </tbody></table>
      )}
    </div>
  );
}

function JobPhmsa({ job, reload }: { job: any; reload: () => void }) {
  const rcp = job.access.mode === 'rcp';
  const { run } = useAction();
  const [id, setId] = useState('');
  const add = () => run(async () => { await api.post(`/api/jobs/${encodeURIComponent(job.jobNo)}/operator-ids`, { operatorId: id }); setId(''); reload(); });
  const del = (x: string) => run(async () => { await api.del(`/api/jobs/${encodeURIComponent(job.jobNo)}/operator-ids/${x}`); reload(); });
  return (
    <div className="card stack">
      <p>PHMSA operator IDs of this job: {job.phmsaOperatorIds.length ? job.phmsaOperatorIds.map((x: string) => <span key={x} className="badge navy" style={{ marginRight: 4 }}>{x}{rcp && <button className="link small" aria-label={`Remove ${x}`} onClick={() => del(x)}> ✕</button>}</span>) : <span className="muted">none</span>}</p>
      {rcp && <div className="row"><input placeholder="PHMSA operator ID" value={id} onChange={(e) => setId(e.target.value.replace(/\D/g, ''))} style={{ width: 200 }} /><button onClick={add} disabled={!id}>Add</button><Link to="/phmsa" className="small">Find an operator…</Link></div>}
      {job.phmsaOperatorIds.length > 0 && <p><Link className="btn primary" to={`/phmsa/operator/j-${encodeURIComponent(job.jobNo)}`}>Open PHMSA annual reports, incidents and advisories</Link></p>}
      {rcp && <p className="small muted">Worksheet questions mapped to PHMSA data are filled in from these operators' reports when a request is created. Client contacts of the job also see this operator's PHMSA filings.</p>}
    </div>
  );
}

function Team({ job, isAdmin }: { job: any; isAdmin: boolean }) {
  return (
    <div className="card stack">
      <div className="grid2">
        <div><label>Job folder (SharePoint, from Navision)</label>{job.jobFolder ? <a href={job.jobFolder} target="_blank" rel="noreferrer" className="small">{job.jobFolder}</a> : <span className="warn-text">No job folder in Navision – files cannot be saved.</span>}</div>
        <div><label>Status</label>{job.status}{job.isActive === false ? ' (closed)' : ''}</div>
      </div>
      <h3>Team (Navision)</h3>
      <table className="t"><thead><tr><th>Name</th><th>Role</th><th>E-mail</th></tr></thead><tbody>
        {job.team.map((t: any) => <tr key={t.resourceNo + t.role}><td>{t.name} <span className="small muted">{t.resourceNo}</span></td><td>{ROLE[t.role] || t.role}</td><td>{t.email}</td></tr>)}
      </tbody></table>
      <h3>Tasks</h3>
      <table className="t"><thead><tr><th>Task</th><th>Description</th><th>Line type</th></tr></thead><tbody>
        {job.tasks.map((t: any) => <tr key={t.taskNo}><td>{t.taskNo}</td><td>{t.description}</td><td>{t.taskType}</td></tr>)}
      </tbody></table>
      {isAdmin && <p className="small muted">Jobs, tasks and teams are read from Navision (Admin › Navision to refresh now).</p>}
    </div>
  );
}
