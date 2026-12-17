import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Modal, useAction } from '@cd/components/ui';
import { api, fmtDateTime, fmtSize, ROLE_LABEL, uploadFiles } from '../api';
import { Status } from './Jobs';

/** Files of the job: posted through the portal, and everything else in the job folder (unattached – requirement 21). */
export function JobFiles({ job }: { job: any }) {
  const { busy, run } = useAction();
  const [data, setData] = useState<any>(null);
  const [filter, setFilter] = useState<'all' | 'unattached' | 'attached'>('all');
  const [q, setQ] = useState('');
  const [attachTo, setAttachTo] = useState<any>(null);
  const input = useRef<HTMLInputElement>(null);
  const load = () => api.get(`/api/jobs/${encodeURIComponent(job.jobNo)}/files`).then(setData);
  useEffect(() => { load(); }, [job.jobNo]);
  const shown = useMemo(() => (data?.files || []).filter((f: any) => (filter === 'all' || (filter === 'unattached' ? !f.activities.length : f.activities.length > 0)) && (!q || `${f.name} ${f.path || ''}`.toLowerCase().includes(q.toLowerCase()))), [data, filter, q]);
  const upload = (files: FileList | null) => files?.length && run(async () => { await uploadFiles(`/api/jobs/${encodeURIComponent(job.jobNo)}/files`, files); await load(); }, 'Saved to the job folder');
  if (!data) return <div className="card muted">Loading the job folder…</div>;
  return (
    <div className="card stack">
      {data.folderError === 'signIn' ? <div className="alert warn">Sign in again to list the job folder in SharePoint. <a href={`/auth/login?returnTo=${encodeURIComponent(location.pathname)}`}>Sign in</a></div>
        : data.folderError && <div className="alert warn">The job folder could not be listed: {data.folderError}</div>}
      <div className="row between">
        <div className="row">
          {(['all', 'unattached', 'attached'] as const).map((k) => <button key={k} className={`small ${filter === k ? 'primary' : ''}`} onClick={() => setFilter(k)}>{k[0].toUpperCase() + k.slice(1)}</button>)}
          <input placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 220 }} />
        </div>
        <div className="row"><input ref={input} type="file" multiple hidden onChange={(e) => upload(e.target.files)} /><button className="primary" disabled={busy} onClick={() => input.current?.click()}>Add files</button></div>
      </div>
      <p className="small muted">New files are saved in the job folder's “{data.subfolder}” subfolder with your SharePoint access. Attaching a file links it to an activity; the file stays where it is in SharePoint.</p>
      <table className="t"><thead><tr><th>File</th><th>Folder</th><th>Size</th><th>Modified</th><th>Activities</th><th /></tr></thead><tbody>
        {shown.map((f: any) => (
          <tr key={`${f.driveId}|${f.itemId}`}>
            <td>{f.id ? <a href={`/api/job-files/${f.id}/download`}>{f.name}</a> : f.name} {f.webUrl && <a href={f.webUrl} target="_blank" rel="noreferrer" className="small" title="Open in SharePoint">↗</a>}</td>
            <td className="small muted">{f.path}</td><td className="small">{fmtSize(f.size)}</td><td className="small">{fmtDateTime(f.createdAt)}</td>
            <td className="small">{f.activities.length ? f.activities.map((a: any) => <div key={a.id}><Link to={`/jobs/${encodeURIComponent(job.jobNo)}/activities/${a.id}`}>{a.title}</Link> <span className="muted">({ROLE_LABEL[a.role] || a.role})</span></div>) : <span className="badge">unattached</span>}</td>
            <td><button className="small" onClick={() => setAttachTo(f)}>Attach…</button></td>
          </tr>
        ))}
        {!shown.length && <tr><td colSpan={6} className="muted">No files.</td></tr>}
      </tbody></table>
      {attachTo && <AttachModal job={job} file={attachTo} onClose={() => setAttachTo(null)} onDone={load} />}
    </div>
  );
}

/** Attach a job file to an activity: link (default), move (from another activity) or copy (a new SharePoint copy). */
export function AttachModal({ job, file, onClose, onDone, fixedActivityId }: { job: any; file: any; onClose: () => void; onDone: () => void; fixedActivityId?: number }) {
  const { busy, run } = useAction();
  const [acts, setActs] = useState<any[]>([]);
  const [activityId, setActivityId] = useState<number | ''>(fixedActivityId || '');
  const [mode, setMode] = useState<'link' | 'move' | 'copy'>('link');
  const [from, setFrom] = useState<number | ''>(file.activities?.[0]?.id || '');
  const [role, setRole] = useState('reference');
  const [rcpOnly, setRcpOnly] = useState(false);
  useEffect(() => { api.get(`/api/jobs/${encodeURIComponent(job.jobNo)}/activities`).then(setActs); }, [job.jobNo]);
  const go = () => run(async () => {
    let id = file.id;
    if (!id) id = (await api.post(`/api/jobs/${encodeURIComponent(job.jobNo)}/files/register`, { driveId: file.driveId, itemId: file.itemId })).id;
    await api.post(`/api/activities/${activityId}/files`, { jobFileId: id, mode, fromActivityId: mode === 'move' ? from : undefined, role, rcpOnly });
    onDone(); onClose();
  }, 'Attached');
  return (
    <Modal title={`Attach “${file.name}”`} onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !activityId} onClick={go}>Attach</button></>}>
      <div className="stack">
        {!fixedActivityId && <div><label>Activity</label><select value={activityId} onChange={(e) => setActivityId(Number(e.target.value) || '')}><option value="">Choose…</option>{acts.map((a) => <option key={a.id} value={a.id}>{a.title}{a.taskNo ? ` (task ${a.taskNo})` : ''}</option>)}</select></div>}
        <div><label>How</label>
          <label className="row" style={{ fontWeight: 400 }}><input type="radio" checked={mode === 'link'} onChange={() => setMode('link')} /> Link – the same file, also on this activity</label>
          {file.activities?.length > 0 && <label className="row" style={{ fontWeight: 400 }}><input type="radio" checked={mode === 'move'} onChange={() => setMode('move')} /> Move from <select value={from} onChange={(e) => setFrom(Number(e.target.value))} style={{ width: 'auto' }}>{file.activities.map((a: any) => <option key={a.id} value={a.id}>{a.title}</option>)}</select></label>}
          <label className="row" style={{ fontWeight: 400 }}><input type="radio" checked={mode === 'copy'} onChange={() => setMode('copy')} /> Copy – a new copy of the file in SharePoint</label></div>
        <div><label>Kind of file</label><select value={role} onChange={(e) => setRole(e.target.value)}>{Object.entries(ROLE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" checked={rcpOnly} onChange={(e) => setRcpOnly(e.target.checked)} /> RCP only – the client does not see this attachment</label>
      </div>
    </Modal>
  );
}

/** Client uploads waiting for an RCP decision (requirement 19): malware-scanned in blob storage, not yet in SharePoint. */
export function StagedUploads({ job }: { job: any }) {
  const { busy, run } = useAction();
  const [rows, setRows] = useState<any[] | null>(null);
  const [all, setAll] = useState(false);
  const [acts, setActs] = useState<any[]>([]);
  const [target, setTarget] = useState<Record<number, string>>({});
  const load = () => api.get(`/api/jobs/${encodeURIComponent(job.jobNo)}/staged${all ? '?all=1' : ''}`).then(setRows);
  useEffect(() => { load(); api.get(`/api/jobs/${encodeURIComponent(job.jobNo)}/activities`).then(setActs); }, [job.jobNo, all]);
  const approve = (s: any) => run(async () => {
    const t = target[s.id] ?? String(s.activityId ?? '');
    await api.post(`/api/staged/${s.id}/approve`, { activityId: t === '' ? null : Number(t) });
    await load();
  }, 'Posted to the job folder');
  const reject = (s: any) => { const note = prompt('Reason (shown in the activity history)?') ?? null; if (note === null) return; run(async () => { await api.post(`/api/staged/${s.id}/reject`, { note }); await load(); }, 'Rejected'); };
  return (
    <div className="card stack">
      <div className="row between"><p className="muted" style={{ margin: 0 }}>Files uploaded by clients are scanned for malware and held outside SharePoint until you approve them.</p>
        <label className="row small" style={{ fontWeight: 400 }}><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> show decided</label></div>
      {!rows ? 'Loading…' : !rows.length ? <p className="muted">Nothing waiting.</p> : (
        <table className="t"><thead><tr><th>File</th><th>From</th><th>Scan</th><th>Attach to</th><th /></tr></thead><tbody>
          {rows.map((s) => (
            <tr key={s.id}>
              <td>{s.scanStatus === 'clean' ? <a href={`/api/staged/${s.id}/download`}>{s.name}</a> : s.name}<div className="small muted">{fmtSize(s.size)}{s.series ? ' · changed version of a shared file' : ''}{s.worksheetItem ? ` · worksheet answer (${s.worksheetItem})` : ''}{s.note ? ` · “${s.note}”` : ''}</div></td>
              <td className="small">{s.uploadedBy}<div className="muted">{fmtDateTime(s.uploadedAt)}</div></td>
              <td><Status s={s.scanStatus} />{s.status !== 'pending' && <div><Status s={s.status} /></div>}</td>
              <td>{s.status === 'pending' && <select value={target[s.id] ?? String(s.activityId ?? '')} onChange={(e) => setTarget({ ...target, [s.id]: e.target.value })}><option value="">Unattached (job folder only)</option>{acts.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}</select>}</td>
              <td className="nowrap">{s.status === 'pending' && <><button className="small primary" disabled={busy || s.scanStatus !== 'clean'} onClick={() => approve(s)}>Approve</button> <button className="small danger" disabled={busy} onClick={() => reject(s)}>Reject</button></>}</td>
            </tr>
          ))}
        </tbody></table>
      )}
    </div>
  );
}
