import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDateTime } from '../api';
import { useMe } from '../App';

export function Notifications() {
  const { reload } = useMe();
  const [rows, setRows] = useState<any[] | null>(null);
  const load = () => api.get('/api/notifications').then(setRows);
  useEffect(() => { load(); }, []);
  const readAll = async () => { await api.post('/api/notifications/read', {}); await load(); reload(); };
  return (
    <div className="card">
      <div className="row between"><h1 style={{ margin: 0 }}>Notifications</h1><button className="small" onClick={readAll}>Mark all read</button></div>
      {!rows ? 'Loading…' : !rows.length ? <p className="muted">Nothing new.</p> : (
        <ul className="timeline">{rows.map((n) => (
          <li key={n.id} style={{ fontWeight: n.read_at ? 400 : 600 }}>
            <span className="muted">{fmtDateTime(n.created_at)}</span> · {n.activity_id ? <Link to={`/jobs/${n.job_no}/activities/${n.activity_id}`}>{n.text}</Link> : n.text}
          </li>))}</ul>
      )}
    </div>
  );
}
