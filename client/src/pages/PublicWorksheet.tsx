import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useAction } from '@cd/components/ui';
import { api, fmtDate } from '../api';
import { WorksheetForm } from '../components/WorksheetForm';

/** A worksheet opened with its unique link (requirement 10) – no sign-in, only this worksheet, only until submitted. */
export function PublicWorksheet() {
  const { token = '' } = useParams();
  const base = `/api/public/w/${encodeURIComponent(token)}`;
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [rev, setRev] = useState(0);
  const { busy, run } = useAction();
  const load = () => fetch(base, { headers: { 'X-Requested-With': 'RCPortal' } }).then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error); setD(j); setRev((x) => x + 1); }).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [token]);
  const upload = async (item: string, files: FileList) => {
    const f = new FormData(); for (const x of Array.from(files)) f.append('files', x, x.name);
    const r = await fetch(`${base}/files/${item}`, { method: 'POST', headers: { 'X-Requested-With': 'RCPortal' }, body: f });
    if (!r.ok) throw new Error((await r.json()).error);
    await load();
  };
  return (
    <main style={{ maxWidth: 900 }}>
      <div className="row" style={{ margin: '1rem 0' }}><img src="/favicon.svg" alt="" width={28} /><strong>RCP</strong></div>
      {err ? <div className="card"><h1>Link not available</h1><p>{err}</p></div>
        : done ? <div className="card"><h1>Thank you</h1><p>Your answers were sent to RCP. This link no longer opens the worksheet.</p></div>
        : !d ? <p className="muted">Loading…</p> : (
          <div className="card">
            <h1 style={{ marginBottom: 0 }}>{d.title}</h1>
            <p className="muted">{d.job.customerName} · {d.job.jobNo} {d.job.description}{d.dueDate ? ` · please respond by ${fmtDate(d.dueDate)}` : ''}</p>
            {d.returnNote && d.status === 'returned' && <div className="alert warn"><strong>RCP asked for changes:</strong> {d.returnNote}</div>}
            <WorksheetForm key={rev} def={d.definition} answers={d.answers} phmsa={d.phmsa} staged={d.staged}
              save={(changed) => fetch(`${base}/answers`, { method: 'PUT', headers: { 'X-Requested-With': 'RCPortal', 'Content-Type': 'application/json' }, body: JSON.stringify({ answers: changed }) }).then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; })}
              visibility={async () => d.visible} upload={upload} />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="primary" disabled={busy} onClick={() => run(async () => {
                await new Promise((r) => setTimeout(r, 1000)); // let the last autosave finish
                const r = await fetch(`${base}/submit`, { method: 'POST', headers: { 'X-Requested-With': 'RCPortal' } });
                if (!r.ok) throw new Error((await r.json()).error);
                setDone(true);
              })}>Submit to RCP</button>
            </div>
            <p className="small muted">Your answers are saved as you type. Files are checked for viruses and reviewed by RCP. Questions? Reply to the e-mail you received.</p>
          </div>
        )}
    </main>
  );
}
