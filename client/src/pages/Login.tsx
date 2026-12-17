import { useEffect, useState } from 'react';
import { api } from '../api';

/** Sign-in (requirement 9): RCP staff with Microsoft; clients with their own Microsoft account or a one-time e-mail link. */
export function Login() {
  const q = new URLSearchParams(location.search);
  const returnTo = q.get('returnTo') || '/';
  const [info, setInfo] = useState<any>(null);
  const [email, setEmail] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(q.get('expired') ? 'That sign-in link has expired or was already used. Ask for a new one below.' : q.get('noaccess') ? 'This address does not have portal access. Ask your RCP project manager.' : null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get('/api/public/info').then(setInfo).catch(() => setInfo({})); }, []);
  const ms = (asClient: boolean) => { location.href = `/auth/login?${asClient ? 'as=client&' : ''}returnTo=${encodeURIComponent(returnTo)}`; };
  const magic = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null); setMsg(null);
    try { setMsg((await api.post('/auth/magic', { email, returnTo })).message); } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };
  const dev = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await api.post('/auth/dev-login', { email }); location.href = returnTo; } catch (x: any) { setErr(x.message); setBusy(false); }
  };
  return (
    <>
      {info && info.environment !== 'production' && <div className="env-banner">TEST SYSTEM ({info.environment})</div>}
      <div className="login-wrap">
        <div className="card stack">
          <div className="row"><img src="/favicon.svg" alt="" width={32} /><h1 style={{ margin: 0 }}>RCP Client Portal</h1></div>
          {err && <div className="alert err">{err}</div>}
          {msg && <div className="alert ok">{msg}</div>}
          {info?.authMode === 'dev' ? (
            <form onSubmit={dev} className="stack">
              <div className="alert warn">Development sign-in (AUTH_MODE=dev): e-mail only. Try pm@rcp.com, admin@rcp.com or jane@bayougas.example (after the PM turns her access on).</div>
              <label htmlFor="e">E-mail</label><input id="e" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
              <button className="primary" disabled={busy}>Sign in</button>
            </form>
          ) : (
            <>
              <h2>RCP employees</h2>
              <button className="primary" onClick={() => ms(false)}>Sign in with your RCP Microsoft account</button>
              <h2>Clients</h2>
              <button onClick={() => ms(true)}>Sign in with Microsoft (your work account)</button>
              <form onSubmit={magic} className="stack">
                <label htmlFor="m">Or e-mail me a one-time sign-in link</label>
                <div className="row"><input id="m" type="email" placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} required className="grow" style={{ width: 'auto' }} />
                  <button disabled={busy} style={{ width: 'auto', margin: 0 }}>Send link</button></div>
              </form>
              <p className="small muted">Access is given by your RCP project manager to the contacts of your project. Questions? Contact your RCP project manager.</p>
            </>
          )}
        </div>
      </div>
    </>
  );
}
