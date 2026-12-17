import { createContext, ReactNode, useContext, useEffect, useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { ToastProvider } from '@cd/components/ui';
import { HelpPage } from '@cd/pages/Help';
import { api, stopEmulation } from './api';
import type { Me } from './types';
import { Login } from './pages/Login';
import { Jobs } from './pages/Jobs';
import { JobPage } from './pages/Job';
import { ActivityPage } from './pages/Activity';
import { PublicWorksheet } from './pages/PublicWorksheet';
import { Workflows, WorkflowEdit } from './pages/Workflows';
import { PhmsaHome, PhmsaOperator, PhmsaExplorer, PhmsaAdminData } from './pages/Phmsa';
import { Admin } from './pages/Admin';
import { Notifications } from './pages/Notifications';

const MeCtx = createContext<{ me: Me; reload: () => void }>(null as any);
export const useMe = () => useContext(MeCtx);

export function App() {
  const loc = useLocation();
  // unique worksheet links work without signing in (requirement 10)
  if (loc.pathname.startsWith('/w/')) return <ToastProvider><Routes><Route path="/w/:token" element={<PublicWorksheet />} /></Routes></ToastProvider>;
  if (loc.pathname.startsWith('/login')) return <ToastProvider><Login /></ToastProvider>;
  return <SignedIn />;
}

function SignedIn() {
  const [me, setMe] = useState<Me | null>(null);
  const load = () => api.get<Me>('/api/me').then(setMe).catch(() => undefined);
  useEffect(() => { load(); }, []);
  if (!me) return <div style={{ padding: '2rem' }} className="muted">Loading…</div>;
  const rcp = me.user.mode === 'rcp';
  return (
    <ToastProvider>
      <MeCtx.Provider value={{ me, reload: load }}>
        <Shell>
          <Routes>
            <Route path="/" element={<Jobs />} />
            <Route path="/jobs/:jobNo" element={<JobPage />} />
            <Route path="/jobs/:jobNo/:tab" element={<JobPage />} />
            <Route path="/jobs/:jobNo/activities/:id" element={<ActivityPage />} />
            <Route path="/phmsa/operator/:opId" element={<PhmsaOperator />} />
            <Route path="/notifications" element={<Notifications />} />
            <Route path="/help/*" element={<HelpPage />} />
            {rcp && <>
              <Route path="/phmsa" element={<PhmsaHome />} />
              <Route path="/phmsa/explorer" element={<PhmsaExplorer />} />
              <Route path="/workflows" element={<Workflows />} />
              <Route path="/workflows/:id" element={<WorkflowEdit />} />
            </>}
            {rcp && me.user.isAdmin && <>
              <Route path="/admin" element={<Navigate to="/admin/status" replace />} />
              <Route path="/admin/phmsa" element={<PhmsaAdminData />} />
              <Route path="/admin/:tab" element={<Admin />} />
            </>}
            <Route path="*" element={<div className="card">Page not found. <Link to="/">Home</Link></div>} />
          </Routes>
        </Shell>
      </MeCtx.Provider>
    </ToastProvider>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const { me } = useMe();
  const u = me.user;
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  const rcp = u.mode === 'rcp';
  const logout = async () => { await api.post('/auth/logout'); location.href = '/login'; };
  const switchMode = async (mode: 'rcp' | 'client') => { await api.post('/auth/mode', { mode }); location.href = '/'; };
  return (
    <>
      {me.environment !== 'production' && <div className="env-banner" role="note">TEST SYSTEM ({me.environment}) – not for real client work. E-mail subjects start with [TEST].</div>}
      <header className={`topbar ${rcp ? '' : 'client-mode'}`}>
        <Link to="/" className="brand"><img src="/favicon.svg" alt="" />RCP Client Portal</Link>
        <button className="menu-btn small" aria-label="Menu" onClick={() => setOpen(!open)}>☰</button>
        <nav className={`nav ${open ? 'open' : ''}`}>
          <NavLink to="/" end>{rcp ? 'My jobs' : 'Your projects'}</NavLink>
          {rcp && <NavLink to="/phmsa">PHMSA</NavLink>}
          {rcp && <NavLink to="/workflows">Workflows</NavLink>}
          {rcp && u.isAdmin && <NavLink to="/admin">Admin</NavLink>}
          <NavLink to="/help">Help</NavLink>
          <span className="grow" />
          <NavLink to="/notifications" title="Notifications">🔔{me.unreadNotifications ? <span className="badge warn" style={{ marginLeft: 4 }}>{me.unreadNotifications}</span> : null}</NavLink>
          {u.kind === 'rcp' && u.canClientMode && (
            <span className="mode-switch" role="group" aria-label="Mode">
              <button className={`small ${rcp ? 'on' : ''}`} aria-pressed={rcp} onClick={() => !rcp && switchMode('rcp')}>RCP</button>
              <button className={`small ${!rcp ? 'on' : ''}`} aria-pressed={!rcp} onClick={() => rcp && switchMode('client')}>Client view</button>
            </span>
          )}
          <span className="small" title={u.email}>{u.name}{u.isAdmin && rcp ? ' (admin)' : ''}</span>
          <button className="link small" onClick={logout}>Sign out</button>
        </nav>
      </header>
      {u.impersonatedBy && (
        <div className="emulating" role="status">
          <span>Emulating {u.name} ({u.email}) – you see what they see. SharePoint and e-mail are off while emulating. Signed in as {u.impersonatedBy.email}.</span>
          <button className="small" onClick={() => stopEmulation()}>Stop emulating</button>
        </div>
      )}
      {!rcp && u.kind === 'rcp' && <div className="alert info" style={{ margin: 0, borderRadius: 0 }}>Client view: you see the portal exactly as a client contact does.</div>}
      <main>{children}</main>
    </>
  );
}
