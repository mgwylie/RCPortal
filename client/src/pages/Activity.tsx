import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Markdown, Modal, useAction } from '@cd/components/ui';
import { api, fmtDate, fmtDateTime, fmtSize, ROLE_LABEL, TYPE_LABEL, uploadFiles } from '../api';
import { Status } from './Jobs';
import { WorksheetForm } from '../components/WorksheetForm';
import { DefinitionEditor } from '../components/DefinitionEditor';
import { AttachModal } from './JobFiles';

export function ActivityPage() {
  const { jobNo = '', id = '' } = useParams();
  const [d, setD] = useState<any>(null);
  const [job, setJob] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  const load = () => api.get(`/api/activities/${id}?job=${encodeURIComponent(jobNo)}`).then((x) => { setD(x); setRev((r) => r + 1); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); api.get(`/api/jobs/${encodeURIComponent(jobNo)}`).then(setJob).catch(() => undefined); }, [id, jobNo]);
  if (err) return <div className="alert err">{err}</div>;
  if (!d || !job) return <div className="muted">Loading…</div>;
  const a = d.activity;
  const rcp = d.access.mode === 'rcp';
  const jobLink = `/jobs/${encodeURIComponent(jobNo)}`;
  return (
    <div className="stack">
      <div className="crumbs small"><Link to="/">{rcp ? 'My jobs' : 'Your projects'}</Link> › <Link to={jobLink}>{jobNo} {job.description}</Link> ›</div>
      <div className={`card ${a.rcpOnly ? 'rcp-only' : ''}`}>
        <div className="row between">
          <div><h1 style={{ marginBottom: 0 }}>{a.title}</h1>
            <div className="muted small">{TYPE_LABEL[a.type] || a.type}{a.taskNo ? ` · task ${a.taskNo} ${job.tasks.find((t: any) => t.taskNo === a.taskNo)?.description || ''}` : ' · whole job'}{d.jobs.length > 1 ? ` · shared with jobs ${d.jobs.join(', ')}` : ''}{a.createdBy ? ` · by ${a.createdBy}` : ''} · {fmtDateTime(a.createdAt)}</div></div>
          <div className="row"><Status s={a.status} />{a.rcpOnly && <span className="badge rcp-only-badge">RCP only</span>}{a.dueDate && <span className="small">due {fmtDate(a.dueDate)}</span>}</div>
        </div>
        {a.body && <Markdown text={a.body} />}
        {rcp && <ActivityActions d={d} job={job} reload={load} />}
      </div>
      {d.worksheet && <WorksheetPanel key={rev} d={d} job={job} reload={load} />}
      <FilesPanel d={d} job={job} reload={load} />
      <LinksPanel d={d} job={job} reload={load} />
      <div className="card"><h2 style={{ marginTop: 0 }}>History</h2>
        <ul className="timeline">{d.log.map((l: any, k: number) => <li key={k}><span className="muted">{fmtDateTime(l.at)}</span> · {l.user || 'system'} · {l.action}</li>)}</ul></div>
    </div>
  );
}

function ActivityActions({ d, job, reload }: { d: any; job: any; reload: () => void }) {
  const a = d.activity;
  const { busy, run } = useAction();
  const [edit, setEdit] = useState(false);
  const [f, setF] = useState<any>({ title: a.title, body: a.body || '', dueDate: a.dueDate || '', taskNo: a.taskNo || '', rcpOnly: a.rcpOnly });
  const status = (s: string) => run(async () => { await api.patch(`/api/activities/${a.id}`, { status: s }); reload(); });
  return (
    <div className="row" style={{ marginTop: '.75rem' }}>
      <button className="small" onClick={() => setEdit(true)}>Edit</button>
      {!['completed', 'cancelled'].includes(a.status) ? <><button className="small primary" disabled={busy} onClick={() => status('completed')}>Mark completed</button>
        <select className="small" style={{ width: 'auto' }} value="" onChange={(e) => e.target.value && status(e.target.value)} aria-label="Set status"><option value="">Set status…</option>{['open', 'awaiting_client', 'received', 'in_review', 'cancelled'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select></>
        : <button className="small" disabled={busy} onClick={() => status('open')}>Reopen</button>}
      {edit && <Modal title="Edit activity" onClose={() => setEdit(false)} footer={<><button onClick={() => setEdit(false)}>Cancel</button><button className="primary" disabled={busy} onClick={() => run(async () => { await api.patch(`/api/activities/${a.id}`, { ...f, taskNo: f.taskNo || null, dueDate: f.dueDate || null }); setEdit(false); reload(); })}>Save</button></>}>
        <div className="stack">
          <div><label>Title</label><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
          <div><label>Description (Markdown)</label><textarea rows={5} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></div>
          <div className="grid2">
            <div><label>Task</label><select value={f.taskNo} onChange={(e) => setF({ ...f, taskNo: e.target.value })}><option value="">General (whole job)</option>{job.tasks.map((t: any) => <option key={t.taskNo} value={t.taskNo}>{t.taskNo} {t.description}</option>)}</select></div>
            <div><label>Due</label><input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></div>
          </div>
          <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" checked={f.rcpOnly} onChange={(e) => setF({ ...f, rcpOnly: e.target.checked })} /> RCP only – hidden from the client</label>
        </div>
      </Modal>}
    </div>
  );
}

// ------------------------------------------------------------------ worksheet
function WorksheetPanel({ d, job, reload }: { d: any; job: any; reload: () => void }) {
  const ws = d.worksheet;
  const rcp = d.access.mode === 'rcp';
  const { busy, run } = useAction();
  const [def, setDef] = useState<any>(ws.definition);
  const [editing, setEditing] = useState(false);
  const [sending, setSending] = useState(false);
  const [links, setLinks] = useState(false);
  const editable = rcp && ['draft', 'returned'].includes(ws.status);
  const clientCanAnswer = !rcp && ['sent', 'in_progress', 'returned'].includes(ws.status);
  const rcpCanAnswer = rcp && !['approved'].includes(ws.status);
  const saveDef = () => run(async () => { await api.put(`/api/worksheets/${ws.id}/definition`, { definition: def }); setEditing(false); reload(); }, 'Worksheet saved');
  return (
    <div className="card">
      <div className="row between">
        <h2 style={{ margin: 0 }}>{ws.title} <Status s={ws.status} /></h2>
        {rcp && <div className="row">
          {editable && !editing && <button onClick={() => setEditing(true)}>Edit questions</button>}
          {editable && !d.activity.rcpOnly && <button className="primary" onClick={() => setSending(true)}>{ws.status === 'returned' ? 'Send again' : 'Send to client'}</button>}
          {['sent', 'in_progress', 'returned'].includes(ws.status) && <button onClick={() => setLinks(true)}>Unique links</button>}
          {ws.status === 'submitted' && <><button disabled={busy} onClick={() => { const note = prompt('What should the client change? (sent to them by e-mail)'); if (note !== null) run(async () => { await api.post(`/api/worksheets/${ws.id}/return`, { note }); reload(); }, 'Returned to the client'); }}>Return for changes</button>
            <button className="primary" disabled={busy} onClick={() => run(async () => { const r = await api.post(`/api/worksheets/${ws.id}/approve`); reload(); return r; }, 'Approved – outputs saved to the job folder')}>Approve</button></>}
          {(ws.definition.outputs || []).map((o: any) => <a key={o.id} className="btn small" href={`/api/worksheets/${ws.id}/outputs/${o.id}`} target="_blank" rel="noreferrer" title="Preview with the current answers">Preview {o.type.toUpperCase()}</a>)}
        </div>}
      </div>
      {ws.returnNote && ws.status === 'returned' && <div className="alert warn" style={{ marginTop: '.75rem' }}><strong>Changes requested:</strong> {ws.returnNote}</div>}
      {rcp && ws.sentAt && <p className="small muted">Sent {fmtDateTime(ws.sentAt)} to {(ws.recipients || []).map((r: any) => r.email).join(', ')}{ws.dueDate ? ` · due ${fmtDate(ws.dueDate)}` : ''}{ws.submittedAt ? ` · submitted ${fmtDateTime(ws.submittedAt)} by ${ws.submittedBy}` : ''}</p>}
      {editing ? <div style={{ marginTop: '1rem' }}>
        <DefinitionEditor def={def} onChange={setDef} />
        <div className="row" style={{ marginTop: '1rem' }}><button className="primary" disabled={busy} onClick={saveDef}>Save questions</button><button onClick={() => { setDef(ws.definition); setEditing(false); }}>Cancel</button></div>
      </div> : (
        <div style={{ marginTop: '1rem' }}>
          <WorksheetForm def={ws.definition} answers={ws.answers} phmsa={ws.phmsa} staged={d.staged} readOnly={!(clientCanAnswer || rcpCanAnswer)} rcpView={rcp}
            save={async (changed) => api.put(`/api/worksheets/${ws.id}/answers`, { answers: changed })}
            visibility={async (answers) => api.post(`/api/worksheets/${ws.id}/visibility`, { answers })}
            upload={async (item, files) => { await uploadFiles(`/api/worksheets/${ws.id}/files/${item}`, files); reload(); }} />
          {clientCanAnswer && <div className="row" style={{ justifyContent: 'flex-end' }}><button className="primary" disabled={busy} onClick={() => run(async () => { await new Promise((r) => setTimeout(r, 1000)); await api.post(`/api/worksheets/${ws.id}/submit`); reload(); }, 'Submitted – thank you')}>Submit to RCP</button></div>}
        </div>
      )}
      {sending && <SendModal ws={ws} job={job} onClose={() => setSending(false)} onDone={reload} />}
      {links && <LinksModal ws={ws} onClose={() => setLinks(false)} />}
    </div>
  );
}

function SendModal({ ws, job, onClose, onDone }: { ws: any; job: any; onClose: () => void; onDone: () => void }) {
  const { busy, run } = useAction();
  const [contacts, setContacts] = useState<any[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [extra, setExtra] = useState('');
  const [message, setMessage] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [uniqueLinks, setUnique] = useState(false);
  const [tickler, setTickler] = useState(true);
  useEffect(() => { api.get(`/api/jobs/${encodeURIComponent(job.jobNo)}/contacts`).then((c) => { setContacts(c); setChosen(c.filter((x: any) => x.portalAccess && x.email).map((x: any) => x.contactNo)); }); }, []);
  const extras = extra.split(/[,;\s]+/).filter(Boolean);
  const send = () => run(async () => { await api.post(`/api/worksheets/${ws.id}/send`, { contactNos: chosen, extraEmails: extras, message, dueDate: dueDate || null, uniqueLinks: uniqueLinks || extras.length > 0, tickler }); onClose(); onDone(); }, 'Sent');
  return (
    <Modal title={`Send “${ws.title}”`} wide onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={busy || (!chosen.length && !extras.length)} onClick={send}>Send from my mailbox</button></>}>
      <div className="stack">
        <div><label>Recipients (job contacts from Navision)</label>
          {contacts.map((c) => <label key={c.contactNo} className="row" style={{ fontWeight: 400 }}><input type="checkbox" disabled={!c.email} checked={chosen.includes(c.contactNo)} onChange={(e) => setChosen(e.target.checked ? [...chosen, c.contactNo] : chosen.filter((x) => x !== c.contactNo))} />{c.name} <span className="muted small">{c.email || 'no e-mail'}{!c.portalAccess ? ' · no portal access – will get a unique link' : ''}</span></label>)}
        </div>
        <div><label>Other people (e-mail addresses – they receive a unique link to this worksheet only)</label><input value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="name@company.com, …" /></div>
        <div><label>Message</label><textarea rows={4} value={message} onChange={(e) => setMessage(e.target.value)} /></div>
        <div className="grid2">
          <div><label>Respond by</label><input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /><div className="small muted">Default: {ws.definition.dueDays ?? 'the portal default'} days</div></div>
          <div className="stack">
            <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" checked={uniqueLinks || extras.length > 0} disabled={extras.length > 0} onChange={(e) => setUnique(e.target.checked)} /> Send unique links (open only this worksheet, no sign-in, until submitted)</label>
            {ws.definition.tickler && <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" checked={tickler} onChange={(e) => setTickler(e.target.checked)} /> Reminders: every {ws.definition.tickler.clientEveryDays ?? '–'} days, up to {ws.definition.tickler.clientMax ?? '–'} times</label>}
          </div>
        </div>
        <p className="small muted">The e-mail is sent from your own Outlook mailbox and appears in your Sent Items.</p>
      </div>
    </Modal>
  );
}

function LinksModal({ ws, onClose }: { ws: any; onClose: () => void }) {
  const { busy, run } = useAction();
  const [rows, setRows] = useState<any[]>([]);
  const [email, setEmail] = useState('');
  const [made, setMade] = useState<string | null>(null);
  const load = () => api.get(`/api/worksheets/${ws.id}/links`).then(setRows);
  useEffect(() => { load(); }, []);
  return (
    <Modal title="Unique worksheet links" onClose={onClose} wide>
      <div className="stack">
        <p className="small muted">A unique link opens only this worksheet, without signing in, until it is submitted. Copy it into your own e-mail or chat.</p>
        <div className="row"><input placeholder="For (e-mail, optional – for the log)" value={email} onChange={(e) => setEmail(e.target.value)} className="grow" style={{ width: 'auto' }} />
          <button className="primary" disabled={busy} onClick={() => run(async () => { const r = await api.post(`/api/worksheets/${ws.id}/links`, { email: email || null }); setMade(r.url); load(); })}>Create link</button></div>
        {made && <div className="alert ok"><div className="mono" style={{ wordBreak: 'break-all' }}>{made}</div><button className="small" onClick={() => navigator.clipboard?.writeText(made)}>Copy</button></div>}
        <table className="t"><thead><tr><th>For</th><th>Created</th><th>Last used</th><th>Expires</th><th /></tr></thead><tbody>
          {rows.map((l) => <tr key={l.id}><td>{l.email || '—'}</td><td className="small">{fmtDateTime(l.created_at)}</td><td className="small">{fmtDateTime(l.last_used_at)}</td><td className="small">{fmtDate(l.expires_at)}</td><td>{l.revoked ? <span className="badge">revoked</span> : <button className="small danger" onClick={() => run(async () => { await api.post(`/api/worksheets/${ws.id}/links/${l.id}/revoke`); load(); })}>Revoke</button>}</td></tr>)}
        </tbody></table>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ files
function FilesPanel({ d, job, reload }: { d: any; job: any; reload: () => void }) {
  const a = d.activity;
  const rcp = d.access.mode === 'rcp';
  const { busy, run } = useAction();
  const input = useRef<HTMLInputElement>(null);
  const changed = useRef<HTMLInputElement>(null);
  const [series, setSeries] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [over, setOver] = useState(false);
  const closed = ['completed', 'cancelled'].includes(a.status);
  const add = (files: FileList | null) => files?.length && run(async () => {
    if (rcp) await uploadFiles(`/api/jobs/${encodeURIComponent(job.jobNo)}/files`, files, { activityId: String(a.id), role: 'reference' });
    else await uploadFiles(`/api/activities/${a.id}/uploads`, files);
    reload();
  }, rcp ? 'Saved to the job folder' : 'Uploaded – RCP will review it');
  const sendChanged = (files: FileList | null) => files?.length && series && run(async () => { await uploadFiles(`/api/activities/${a.id}/uploads`, files, { series }); setSeries(null); reload(); }, 'Changed version uploaded – RCP will review it');
  const bySeries = new Map<string, any[]>();
  for (const s of d.shared) bySeries.set(s.series, [...(bySeries.get(s.series) || []), s]);
  return (
    <div className="card stack">
      <h2 style={{ margin: 0 }}>Files</h2>
      {bySeries.size > 0 && <div><h3>{rcp ? 'Shared with the client' : 'From RCP'}</h3>
        {[...bySeries.entries()].map(([k, versions]) => (
          <div key={k} className="def-item">
            <div className="row between"><strong>{versions[0].name}</strong>{!rcp && !closed && <button className="small" onClick={() => { setSeries(k); setTimeout(() => changed.current?.click()); }}>Upload a changed version</button>}</div>
            {versions.map((v) => <div key={v.id} className="small row">v{v.version} · {v.direction === 'to_client' ? 'from RCP' : 'changed by client'} · {fmtDateTime(v.createdAt)}{v.by ? ` · ${v.by}` : ''}{v.withdrawn && <span className="badge">withdrawn</span>}
              {(!v.withdrawn || rcp) && <a href={`/api/shared-files/${v.id}/download`}>download</a>}{v.note && <span className="muted">“{v.note}”</span>}
              {rcp && !v.withdrawn && <button className="link small" onClick={() => run(async () => { await api.post(`/api/shared-files/${v.id}/withdraw`); reload(); })}>withdraw</button>}</div>)}
          </div>))}
        <input ref={changed} type="file" hidden onChange={(e) => sendChanged(e.target.files)} />
      </div>}
      <div><h3>{rcp ? 'Attached files (SharePoint)' : 'Files in the project'}</h3>
        {!d.files.length ? <p className="muted small">None.</p> : <table className="t"><tbody>
          {d.files.map((f: any) => <tr key={f.attachmentId} className={f.rcpOnly ? 'rcp-only' : ''}>
            <td>{rcp ? <a href={`/api/job-files/${f.id}/download`}>{f.name}</a> : f.name} {rcp && f.webUrl && <a href={f.webUrl} target="_blank" rel="noreferrer" className="small">↗</a>}{f.rcpOnly && <span className="badge rcp-only-badge">RCP only</span>}</td>
            <td className="small">{ROLE_LABEL[f.role] || f.role}</td><td className="small">{fmtSize(f.size)}</td><td className="small">{f.attachedBy} {fmtDateTime(f.attachedAt)}</td>
            {rcp && <td className="nowrap">{!a.rcpOnly && !f.rcpOnly && <button className="small" disabled={busy} title="Copy this file (read-only, versioned) for the client" onClick={() => run(async () => { const note = prompt('Note to the client (optional)') ?? undefined; await api.post(`/api/activities/${a.id}/share`, { jobFileId: f.id, note }); reload(); }, 'Shared with the client')}>Share with client</button>}
              <button className="small" onClick={() => run(async () => { await api.del(`/api/activities/${a.id}/files/${f.attachmentId}`); reload(); })}>Detach</button></td>}
          </tr>)}</tbody></table>}
      </div>
      {d.staged.length > 0 && <div><h3>{rcp ? 'Client uploads waiting for approval' : 'Your uploads'}</h3>
        {d.staged.map((s: any) => <div key={s.id} className="small row">📎 {s.name} · {fmtDateTime(s.uploadedAt)} · <Status s={s.status === 'pending' ? s.scanStatus === 'pending' ? 'pending' : s.scanStatus === 'clean' ? 'received' : s.scanStatus : s.status} />{s.decisionNote && <span className="muted">“{s.decisionNote}”</span>}</div>)}
        {rcp && <Link to={`/jobs/${encodeURIComponent(job.jobNo)}/uploads`} className="small">Review uploads</Link>}
      </div>}
      {!closed && <div className={`drop-zone ${over ? 'over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}>
        Drop files here or <button className="link" onClick={() => input.current?.click()}>choose files</button>{rcp && <> · <button className="link" onClick={() => setPicker(true)}>attach a file from the job folder</button></>}
        <input ref={input} type="file" multiple hidden onChange={(e) => add(e.target.files)} />
        {!rcp && <div className="small">Files are checked for viruses and reviewed by RCP before they are added to the project.</div>}
      </div>}
      {picker && <JobFilePicker job={job} activityId={a.id} onClose={() => setPicker(false)} onDone={reload} />}
    </div>
  );
}

function JobFilePicker({ job, activityId, onClose, onDone }: { job: any; activityId: number; onClose: () => void; onDone: () => void }) {
  const [files, setFiles] = useState<any[] | null>(null);
  const [q, setQ] = useState('');
  const [pick, setPick] = useState<any>(null);
  useEffect(() => { api.get(`/api/jobs/${encodeURIComponent(job.jobNo)}/files`).then((r) => setFiles(r.files)); }, []);
  if (pick) {
    return <AttachModal job={job} file={pick} fixedActivityId={activityId} onClose={onClose} onDone={onDone} />;
  }
  return (
    <Modal title="Attach a file from the job folder" wide onClose={onClose}>
      <input placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
      {!files ? <p className="muted">Loading…</p> : <table className="t" style={{ marginTop: '.5rem' }}><tbody>
        {files.filter((f) => !q || `${f.name} ${f.path}`.toLowerCase().includes(q.toLowerCase())).slice(0, 300).map((f) => <tr key={`${f.driveId}|${f.itemId}`}><td>{f.name}<div className="small muted">{f.path}</div></td><td>{f.activities.length ? `${f.activities.length} activit${f.activities.length > 1 ? 'ies' : 'y'}` : 'unattached'}</td><td><button className="small" onClick={() => setPick(f)}>Choose</button></td></tr>)}
      </tbody></table>}
    </Modal>
  );
}

// ------------------------------------------------------------------ links to prior work
function LinksPanel({ d, job, reload }: { d: any; job: any; reload: () => void }) {
  const rcp = d.access.mode === 'rcp';
  const { busy, run } = useAction();
  const [adding, setAdding] = useState(false);
  const [prior, setPrior] = useState<any[]>([]);
  const [target, setTarget] = useState<number | ''>('');
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [rcpOnly, setRcpOnly] = useState(false);
  useEffect(() => { if (adding) api.get(`/api/jobs/${encodeURIComponent(job.jobNo)}/prior-activities`).then(setPrior); }, [adding]);
  if (!rcp && !d.links.length) return null;
  return (
    <div className="card">
      <div className="row between"><h2 style={{ margin: 0 }}>Links</h2>{rcp && <button className="small" onClick={() => setAdding(true)}>Add link</button>}</div>
      {!d.links.length ? <p className="muted small">Link prior deliverables or activities of earlier jobs, or a web page.</p> : <ul>
        {d.links.map((l: any) => <li key={l.id}>{l.targetActivityId ? (rcp ? <Link to={`/jobs/${encodeURIComponent(l.targetJobNo)}/activities/${l.targetActivityId}`}>{l.label || l.targetTitle}</Link> : <span>{l.label || l.targetTitle}</span>) : <a href={l.url} target="_blank" rel="noreferrer">{l.label || l.url}</a>}
          {l.targetJobNo && <span className="small muted"> (job {l.targetJobNo})</span>}{l.rcpOnly && <span className="badge rcp-only-badge">RCP only</span>}
          {rcp && <button className="link small" onClick={() => run(async () => { await api.del(`/api/activities/${d.activity.id}/links/${l.id}`); reload(); })}> remove</button>}</li>)}
      </ul>}
      {adding && <Modal title="Add a link" onClose={() => setAdding(false)} footer={<><button onClick={() => setAdding(false)}>Cancel</button><button className="primary" disabled={busy || (!target && !url)} onClick={() => run(async () => { await api.post(`/api/activities/${d.activity.id}/links`, { targetActivityId: target || undefined, url: target ? undefined : url, label, rcpOnly }); setAdding(false); reload(); })}>Add</button></>}>
        <div className="stack">
          <div><label>Activity or deliverable of an earlier job of {job.corporationName || job.customerName}</label><select value={target} onChange={(e) => setTarget(Number(e.target.value) || '')}><option value="">—</option>{prior.map((p) => <option key={p.id} value={p.id}>{p.jobNo} · {p.title} ({TYPE_LABEL[p.type] || p.type})</option>)}</select></div>
          <div><label>… or a web address</label><input value={url} disabled={!!target} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" /></div>
          <div><label>Label</label><input value={label} onChange={(e) => setLabel(e.target.value)} /></div>
          <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" checked={rcpOnly} onChange={(e) => setRcpOnly(e.target.checked)} /> RCP only</label>
        </div>
      </Modal>}
    </div>
  );
}
