import { useEffect, useState } from 'react';
import { Link, NavLink, useParams } from 'react-router-dom';
import { PhmsaFilings } from '@cd/pages/PhmsaFilings';
import { AdminExplorer } from '@cd/pages/admin/Explorer';
import { AdminPhmsa } from '@cd/pages/admin/Phmsa';
import { api } from '../api';
import { useMe } from '../App';

/**
 * The PHMSA tab (requirement 16) – CrawfishDimple's own pages: operator search with drill-down to an operator's
 * annual and incident reports (PhmsaFilings), the data explorer, and (administrators) the data downloads.
 */
function PhmsaTabs() {
  const { me } = useMe();
  return (
    <nav className="tabs">
      <NavLink to="/phmsa" end>Operators</NavLink>
      <NavLink to="/phmsa/explorer">Data explorer</NavLink>
      {me.user.isAdmin && <NavLink to="/admin/phmsa">Data downloads (admin)</NavLink>}
    </nav>
  );
}

export function PhmsaHome() {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => {
    if (q.trim().length < 2) { setRows(null); return; }
    const t = setTimeout(() => api.get(`/api/phmsa/operators?q=${encodeURIComponent(q.trim())}`).then(setRows).catch(() => setRows([])), 300);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div>
      <h1>PHMSA</h1>
      <PhmsaTabs />
      <div className="card stack">
        <label htmlFor="opq">Find an operator (name or PHMSA operator ID)</label>
        <input id="opq" value={q} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Bayou or 12345" autoFocus />
        {rows && (!rows.length ? <p className="muted">No gas distribution operator found. The data explorer covers every pipeline type.</p> : (
          <table className="t"><thead><tr><th>Operator</th><th>ID</th><th>States</th><th>Years</th><th>Our jobs</th></tr></thead><tbody>
            {rows.map((r) => <tr key={r.operatorId}><td><Link to={`/phmsa/operator/p-${r.operatorId}`}>{r.name}</Link></td><td>{r.operatorId}</td><td className="small">{r.states.join(', ')}</td><td className="small">{r.firstYear}–{r.lastYear}</td>
              <td className="small">{r.jobs.map((j: any) => <div key={j.jobNo}><Link to={`/jobs/${encodeURIComponent(j.jobNo)}`}>{j.jobNo}</Link> {j.description}</div>)}</td></tr>)}
          </tbody></table>
        ))}
      </div>
    </div>
  );
}

/** One operator's (or one job's operators') PHMSA filings – CrawfishDimple's page, scoped by RCPortal. */
export function PhmsaOperator() {
  const { opId = '' } = useParams();
  const { me } = useMe();
  const [info, setInfo] = useState<any>(null);
  useEffect(() => { api.get(`/api/operators/${encodeURIComponent(opId)}`).then(setInfo).catch(() => setInfo(null)); }, [opId]);
  const jobNo = opId.startsWith('j-') ? opId.slice(2) : null;
  return (
    <div>
      <div className="crumbs small">{jobNo ? <Link to={`/jobs/${encodeURIComponent(jobNo)}`}>Job {jobNo}</Link> : <Link to="/phmsa">PHMSA</Link>} ›</div>
      {info && <p className="muted">{info.operator.name} · PHMSA operator ID(s) {info.phmsaIds.map((p: any) => p.phmsa_operator_id).join(', ') || '—'}</p>}
      {me.user.mode === 'rcp' && <PhmsaTabs />}
      <PhmsaFilings />
    </div>
  );
}

export function PhmsaExplorer() { return <div><h1>PHMSA</h1><PhmsaTabs /><AdminExplorer /></div>; }
export function PhmsaAdminData() { return <div><h1>PHMSA</h1><PhmsaTabs /><AdminPhmsa /></div>; }
