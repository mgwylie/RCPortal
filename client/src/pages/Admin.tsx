import { useEffect, useState } from 'react';
import { Link, NavLink, useParams } from 'react-router-dom';
import { Modal, useAction } from '@cd/components/ui';
import { api, fmtDateTime, startEmulation } from '../api';

export function Admin() {
  const { tab = 'status' } = useParams();
  return (
    <div>
      <h1>Administration</h1>
      <nav className="tabs">
        {[['status', 'Status'], ['settings', 'Settings'], ['users', 'Users'], ['navision', 'Navision'], ['log', 'Activity log'], ['email', 'E-mail log']].map(([k, l]) => <NavLink key={k} to={`/admin/${k}`}>{l}</NavLink>)}
        <Link to="/admin/phmsa">PHMSA data</Link>
      </nav>
      {tab === 'status' && <Status />}
      {tab === 'settings' && <Settings />}
      {tab === 'users' && <Users />}
      {tab === 'navision' && <Navision />}
      {tab === 'log' && <Log />}
      {tab === 'email' && <EmailLog />}
    </div>
  );
}

function Status() {
  const [s, setS] = useState<any>(null);
  const { busy, run } = useAction();
  useEffect(() => { api.get('/api/admin/status').then(setS); }, []);
  if (!s) return <div className="muted">Loading…</div>;
  return (
    <div className="stack">
      {s.problems.length > 0 && <div className="alert err">{s.problems.map((p: string) => <div key={p}>{p}</div>)}</div>}
      <div className="kpis">{Object.entries(s.counts).map(([k, v]) => <div key={k} className="card"><div className="n">{String(v)}</div><div className="small muted">{k}</div></div>)}</div>
      <div className="card"><table className="t"><tbody>
        <tr><th>Environment</th><td>{s.environment} · build {s.build.number} {s.build.builtAt ? `(${fmtDateTime(s.build.builtAt)})` : ''}</td></tr>
        <tr><th>Sign-in</th><td>{s.authMode}</td></tr>
        {Object.entries(s.modes).map(([k, v]) => <tr key={k}><th>{k}</th><td>{String(v)}</td></tr>)}
        <tr><th>Last Navision sync</th><td>{s.lastNavSync ? `${fmtDateTime(s.lastNavSync.finished_at || s.lastNavSync.started_at)} – ${s.lastNavSync.status}` : 'never'}</td></tr>
      </tbody></table>
        <div className="row" style={{ marginTop: '.75rem' }}><button disabled={busy} onClick={() => run(() => api.post('/api/admin/run/ticklers'), 'Reminders checked')}>Run reminders now</button><button disabled={busy} onClick={() => run(() => api.post('/api/admin/run/scan-poll'), 'Scan results checked')}>Check scan results now</button></div></div>
    </div>
  );
}

function Settings() {
  const [s, setS] = useState<Record<string, any> | null>(null);
  const [v, setV] = useState<Record<string, string>>({});
  const { busy, run } = useAction();
  useEffect(() => { api.get('/api/admin/settings').then((x) => { setS(x); setV(Object.fromEntries(Object.entries(x).map(([k, o]: any) => [k, o.value]))); }); }, []);
  if (!s) return <div className="muted">Loading…</div>;
  const bool = (k: string) => /^(true|false)$/.test(s[k].value);
  return (
    <div className="card stack">
      {Object.entries(s).map(([k, o]: any) => <div key={k}>
        <label>{o.label}{o.isDefault && <span className="small muted"> (default)</span>}</label>
        {bool(k) ? <select value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} style={{ width: 120 }}><option value="true">Yes</option><option value="false">No</option></select> : <input value={v[k] ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} />}
        {k === 'clientDataSubfolder' && <div className="small muted">Created in each job's SharePoint folder (from Navision) the first time something is saved. Test and production both write to the real job folders, so the test system uses a different name.</div>}
      </div>)}
      <div><button className="primary" disabled={busy} onClick={() => run(async () => { const changed = Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== s[k].value)); setS(await api.put('/api/admin/settings', changed)); }, 'Saved')}>Save</button></div>
    </div>
  );
}

function Users() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [q, setQ] = useState('');
  const { run } = useAction();
  const load = () => api.get(`/api/admin/users?q=${encodeURIComponent(q)}`).then(setRows);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [q]);
  const upd = (u: any, b: any) => run(async () => { await api.put(`/api/admin/users/${u.id}`, b); await load(); });
  return (
    <div className="card stack">
      <p className="small muted">People appear here when they first sign in. RCP users' job access comes from Navision; clients' access is turned on per job contact by the job team.</p>
      <input placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
      {!rows ? 'Loading…' : <table className="t"><thead><tr><th>User</th><th>Kind</th><th>Navision resource</th><th>Last sign-in</th><th>Admin</th><th>Active</th><th /></tr></thead><tbody>
        {rows.map((u) => <tr key={u.id}><td>{u.name}<div className="small muted">{u.email}</div></td><td>{u.kind}</td><td>{u.kind === 'rcp' ? <input className="small" style={{ width: 90 }} defaultValue={u.resourceNo || ''} aria-label="Navision resource no." title="Found by User ID (RCPINC\\name) at sign-in, as in RCPTime. Enter it for a person whose sign-in address is not their Navision User ID." onBlur={(e) => e.target.value.trim() !== (u.resourceNo || '') && upd(u, { resourceNo: e.target.value.trim() })} /> : ''}</td><td className="small">{fmtDateTime(u.lastLoginAt)}</td>
          <td>{u.kind === 'rcp' && <input type="checkbox" checked={u.isAdmin} onChange={(e) => upd(u, { isAdmin: e.target.checked })} aria-label="Administrator" />}</td>
          <td><input type="checkbox" checked={u.isActive} onChange={(e) => upd(u, { isActive: e.target.checked })} aria-label="Active" /></td>
          <td>{u.isActive && <button className="small" onClick={() => startEmulation(u)} title="See the portal as this user (logged)">Emulate</button>}</td></tr>)}
      </tbody></table>}
    </div>
  );
}

function Navision() {
  const [runs, setRuns] = useState<any[]>([]);
  const { busy, run } = useAction();
  const load = () => api.get('/api/admin/nav/runs').then(setRuns);
  useEffect(() => { load(); }, []);
  return (
    <div className="card stack">
      <p className="small muted">Jobs, job tasks and job teams are read from Navision (read only) every few hours; contacts are read live. Navision is the system of record – the portal never changes it.</p>
      <div><button className="primary" disabled={busy} onClick={() => run(async () => { const r = await api.post('/api/admin/nav/sync'); await load(); return r; }, 'Navision data refreshed')}>Refresh from Navision now</button></div>
      <table className="t"><thead><tr><th>Started</th><th>Finished</th><th>Status</th><th>Result</th></tr></thead><tbody>
        {runs.map((r) => <tr key={r.id}><td className="small">{fmtDateTime(r.started_at)}</td><td className="small">{fmtDateTime(r.finished_at)}</td><td>{r.status}</td><td className="small mono" style={{ whiteSpace: 'pre-wrap' }}>{r.log}</td></tr>)}
      </tbody></table>
    </div>
  );
}

function Log() {
  const [f, setF] = useState({ jobNo: '', email: '', action: '' });
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => { const t = setTimeout(() => api.get(`/api/admin/log?${new URLSearchParams(Object.entries(f).filter(([, v]) => v) as any)}`).then(setRows), 300); return () => clearTimeout(t); }, [f]);
  return (
    <div className="card stack">
      <div className="row"><input placeholder="Job" value={f.jobNo} onChange={(e) => setF({ ...f, jobNo: e.target.value })} style={{ width: 140 }} /><input placeholder="User e-mail" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} style={{ width: 220 }} /><input placeholder="Action starts with…" value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })} style={{ width: 200 }} /></div>
      {!rows ? 'Loading…' : <table className="t"><thead><tr><th>When</th><th>User</th><th>Action</th><th>Job / activity</th><th>Details</th></tr></thead><tbody>
        {rows.map((r) => <tr key={r.id}><td className="small nowrap">{fmtDateTime(r.at)}</td><td className="small">{r.user_email}{r.impersonator_email ? ` (by ${r.impersonator_email})` : ''}<div className="muted">{r.mode}</div></td><td className="small">{r.action}{r.client_visible && <span className="badge" style={{ marginLeft: 4 }}>client sees</span>}</td>
          <td className="small">{r.job_no}{r.activity_id ? <> · <Link to={`/jobs/${r.job_no}/activities/${r.activity_id}`}>#{r.activity_id}</Link></> : ''}</td><td className="small mono" style={{ maxWidth: 420, overflowWrap: 'anywhere' }}>{r.details ? JSON.stringify(r.details) : ''}</td></tr>)}
      </tbody></table>}
    </div>
  );
}

function EmailLog() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [open, setOpen] = useState<any>(null);
  useEffect(() => { api.get('/api/admin/email-log').then(setRows); }, []);
  return (
    <div className="card">
      {!rows ? 'Loading…' : <table className="t"><thead><tr><th>When</th><th>Via</th><th>From</th><th>To</th><th>Subject</th><th>Status</th></tr></thead><tbody>
        {rows.map((r) => <tr key={r.id}><td className="small nowrap">{fmtDateTime(r.at)}</td><td className="small">{r.via}</td><td className="small">{r.from_address}</td><td className="small">{(r.to?.to || []).join(', ')}</td><td><button className="link" onClick={() => api.get(`/api/admin/email-log/${r.id}`).then(setOpen)}>{r.subject}</button></td><td>{r.status}{r.error && <div className="small err-text">{r.error}</div>}</td></tr>)}
      </tbody></table>}
      {open && <Modal title={open.subject} wide onClose={() => setOpen(null)}><iframe title="E-mail" sandbox="" srcDoc={open.body_html} style={{ width: '100%', height: '60vh', border: '1px solid var(--line)' }} /></Modal>}
    </div>
  );
}
