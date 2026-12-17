import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate, STATUS_LABEL } from '../api';
import { useMe } from '../App';
import type { Job } from '../types';

const ROLE: Record<string, string> = { project_manager: 'PM', director: 'Director', executive: 'Executive', opportunity_team: 'Opportunity team' };

export function Jobs() {
  const { me } = useMe();
  const rcp = me.user.mode === 'rcp';
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const [requests, setRequests] = useState<any[]>([]);
  useEffect(() => { api.get(`/api/jobs${all ? '?all=1' : ''}`).then(setJobs); }, [all]);
  useEffect(() => { if (!rcp) api.get('/api/my-requests').then(setRequests).catch(() => setRequests([])); }, [rcp]);
  const shown = useMemo(() => (jobs || []).filter((j) => !q || `${j.jobNo} ${j.description} ${j.customerName}`.toLowerCase().includes(q.toLowerCase())), [jobs, q]);
  if (!jobs) return <div className="muted">Loading…</div>;
  return (
    <div className="stack">
      {!rcp && requests.length > 0 && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Waiting for you</h2>
          <table className="t"><thead><tr><th>Request</th><th>Project</th><th>Due</th><th>Status</th></tr></thead><tbody>
            {requests.map((r) => <tr key={r.id}><td><Link to={`/jobs/${r.jobNo}/activities/${r.id}`}>{r.title}</Link></td><td>{r.jobNo} {r.jobDescription}</td><td>{fmtDate(r.dueDate)}</td><td><Status s={r.status} /></td></tr>)}
          </tbody></table>
        </div>
      )}
      <div className="card">
        <div className="row between">
          <h1 style={{ margin: 0 }}>{rcp ? 'My jobs' : 'Your projects'}</h1>
          <div className="row">
            <input placeholder="Search job, description or customer" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 300 }} aria-label="Search" />
            {rcp && <label className="row small" style={{ fontWeight: 400 }}><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> include closed</label>}
          </div>
        </div>
        {rcp && me.user.isAdmin && <p className="small muted">As an administrator you see every job; opening a job you are not on is logged.</p>}
        {rcp && !me.user.resourceNo && !me.user.isAdmin && <div className="alert warn">Your sign-in is not linked to a Navision resource, so no jobs are shown. Ask an administrator to check your Navision User ID.</div>}
        {!shown.length ? <p className="muted">{rcp ? 'No jobs. Jobs appear when you are the Executive, Director or Project Manager of the job in Navision, or on its opportunity team.' : 'No projects yet.'}</p> : (
          <table className="t"><thead><tr><th>Job</th><th>Description</th><th>Customer</th>{rcp ? <><th>Your role</th><th>Open</th><th>To approve</th></> : <th>Waiting for you</th>}</tr></thead><tbody>
            {shown.map((j) => (
              <tr key={j.jobNo}>
                <td className="nowrap"><Link to={`/jobs/${encodeURIComponent(j.jobNo)}`}>{j.jobNo}</Link>{j.isActive === false && <span className="badge" style={{ marginLeft: 4 }}>closed</span>}</td>
                <td>{j.description}</td><td>{j.customerName}</td>
                {rcp ? <><td className="small">{(j.roles || []).map((r) => ROLE[r] || r).join(', ')}</td><td>{j.openActivities || ''}</td><td>{j.pendingUploads ? <span className="badge warn">{j.pendingUploads}</span> : ''}</td></>
                  : <td>{j.waitingForYou ? <span className="badge warn">{j.waitingForYou}</span> : ''}</td>}
              </tr>
            ))}
          </tbody></table>
        )}
      </div>
    </div>
  );
}

export function Status({ s }: { s: string }) {
  const [c, l] = STATUS_LABEL[s] || ['', s];
  return <span className={`badge ${c}`}>{l}</span>;
}
