import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@cd/styles.css';
import '../src/portal.css';

/**
 * RCPortal Outlook add-in (requirement 26): post the open e-mail and/or its attachments to a job's SharePoint folder,
 * attached to an activity (optionally completing it), as a new logged action, or unattached in the job.
 * Separate from the RCPTime add-in; same model. Sign-in is Office SSO (the server exchanges the token on behalf of
 * the user, so files are saved with the user's own SharePoint access).
 */
declare const Office: any;

let ssoToken: { v: string; at: number } | null = null;
async function token(): Promise<string> {
  if (ssoToken && Date.now() - ssoToken.at < 4 * 60_000) return ssoToken.v;
  const dev = new URLSearchParams(location.search).get('dev'); // local testing with AUTH_MODE=dev only
  const v = dev ? `dev:${dev}` : await Office.auth.getAccessToken({ allowSignInPrompt: true, allowConsentPrompt: true, forMSGraphAccess: true });
  ssoToken = { v, at: Date.now() };
  return v;
}
async function call<T = any>(path: string, body?: any): Promise<T> {
  const r = await fetch(`/api/outlook${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${await token()}`, 'X-Requested-With': 'RCPortal', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

function Pane() {
  const item = Office.context?.mailbox?.item;
  const atts: { name: string; isInline: boolean }[] = (item?.attachments || []).filter((a: any) => !a.isInline && a.attachmentType !== 'item');
  const [me, setMe] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [jobs, setJobs] = useState<any[]>([]);
  const [jobNo, setJobNo] = useState(() => localStorage.getItem('rcportal.lastJob') || '');
  const [tasks, setTasks] = useState<any[]>([]);
  const [taskNo, setTaskNo] = useState('');
  const [acts, setActs] = useState<any[]>([]);
  const [target, setTarget] = useState<string>('unattached'); // unattached | new | <activity id>
  const [newTitle, setNewTitle] = useState(item?.subject || '');
  const [mode, setMode] = useState<'email' | 'attachments' | 'both'>(atts.length ? 'both' : 'email');
  const [chosen, setChosen] = useState<string[]>(atts.map((a) => a.name));
  const [complete, setComplete] = useState(false);
  const [rcpOnly, setRcpOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<any>(null);
  useEffect(() => { call('/me').then(setMe).catch((e) => setErr(e.message)); }, []);
  useEffect(() => { if (!me) return; const t = setTimeout(() => call(`/jobs?q=${encodeURIComponent(q)}`).then(setJobs).catch((e) => setErr(e.message)), 250); return () => clearTimeout(t); }, [q, me]);
  useEffect(() => { if (!me || !jobNo) return; call(`/jobs/${encodeURIComponent(jobNo)}/tasks`).then(setTasks).catch(() => setTasks([])); }, [jobNo, me]);
  useEffect(() => { if (!me || !jobNo) return; call(`/jobs/${encodeURIComponent(jobNo)}/activities${taskNo ? `?taskNo=${encodeURIComponent(taskNo)}` : ''}`).then(setActs).catch(() => setActs([])); }, [jobNo, taskNo, me]);
  const post = async () => {
    setBusy(true); setErr(null); setDone(null);
    try {
      const itemId = Office.context.mailbox.convertToRestId(item.itemId, Office.MailboxEnums.RestVersion.v2_0);
      const r = await call('/post', {
        itemId, jobNo, taskNo: taskNo || null, mode, attachmentNames: mode === 'email' ? undefined : chosen, rcpOnly,
        activityId: /^\d+$/.test(target) ? Number(target) : undefined, newActivity: target === 'new' ? { title: newTitle, rcpOnly: true } : undefined, complete: /^\d+$/.test(target) && complete,
      });
      localStorage.setItem('rcportal.lastJob', jobNo);
      setDone(r);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  if (!me) return <div className="card">{err ? <div className="alert err">{err}</div> : 'Signing in…'}</div>;
  return (
    <div className="stack" style={{ padding: '.75rem' }}>
      {me.environment !== 'production' && <div className="env-banner">TEST ({me.environment})</div>}
      <div className="small muted">Signed in as {me.email}</div>
      {err && <div className="alert err">{err}</div>}
      {done && <div className="alert ok">Saved {done.saved.length} file(s) to job {jobNo}{done.unattached ? ' (unattached)' : ''}.</div>}
      <div><label>Job</label><input placeholder="Search job, description or customer" value={q} onChange={(e) => setQ(e.target.value)} />
        <select size={6} value={jobNo} onChange={(e) => { setJobNo(e.target.value); setTaskNo(''); setTarget('unattached'); }} style={{ marginTop: '.3rem' }}>
          {jobs.map((j) => <option key={j.jobNo} value={j.jobNo}>{j.jobNo} · {j.description} · {j.customerName}</option>)}
        </select></div>
      {jobNo && <>
        <div><label>Task (optional)</label><select value={taskNo} onChange={(e) => setTaskNo(e.target.value)}><option value="">— whole job —</option>{tasks.map((t) => <option key={t.taskNo} value={t.taskNo}>{t.taskNo} {t.description}</option>)}</select></div>
        <div><label>Activity</label><select value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="unattached">Leave unattached in the job</option><option value="new">New logged action (RCP only)</option>
          {acts.map((a) => <option key={a.id} value={a.id}>{a.title}{a.rcpOnly ? ' (RCP only)' : ''}</option>)}</select></div>
        {target === 'new' && <div><label>Title</label><input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} /></div>}
        {/^\d+$/.test(target) && <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" checked={complete} onChange={(e) => setComplete(e.target.checked)} /> Mark the activity completed</label>}
        <div><label>Post</label>
          <label className="row" style={{ fontWeight: 400 }}><input type="radio" checked={mode === 'email'} onChange={() => setMode('email')} /> The e-mail (.eml, attachments inside)</label>
          {atts.length > 0 && <><label className="row" style={{ fontWeight: 400 }}><input type="radio" checked={mode === 'attachments'} onChange={() => setMode('attachments')} /> Attachments only</label>
            <label className="row" style={{ fontWeight: 400 }}><input type="radio" checked={mode === 'both'} onChange={() => setMode('both')} /> The e-mail and its attachments as separate files</label></>}
          {mode !== 'email' && atts.map((a) => <label key={a.name} className="row small" style={{ fontWeight: 400, marginLeft: '1.2rem' }}><input type="checkbox" checked={chosen.includes(a.name)} onChange={(e) => setChosen(e.target.checked ? [...chosen, a.name] : chosen.filter((x) => x !== a.name))} />{a.name}</label>)}
        </div>
        <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" checked={rcpOnly} onChange={(e) => setRcpOnly(e.target.checked)} /> RCP only (client does not see the files)</label>
        <button className="primary" disabled={busy || (mode !== 'email' && !chosen.length)} onClick={post}>{busy ? 'Saving…' : 'Post to job'}</button>
      </>}
    </div>
  );
}

const start = () => createRoot(document.getElementById('root')!).render(<StrictMode><Pane /></StrictMode>);
if (typeof Office !== 'undefined' && Office.onReady) Office.onReady(start); else start();
