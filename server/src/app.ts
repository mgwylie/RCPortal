import express from 'express';
import session from 'express-session';
import path from 'node:path';
import fs from 'node:fs';
import { config } from './config.js';
import { HttpError } from './errors.js';
import { logAction } from './log.js';
import { cd } from './phmsa/bridge.js';
import { KnexSessionStore } from './auth/sessionStore.js';
import { authRouter } from './auth/routes.js';
import { loadUser } from './auth/users.js';
import { requireUser } from './routes/guards.js';
import { jobsRouter } from './routes/jobs.js';
import { activitiesRouter } from './routes/activities.js';
import { worksheetsRouter } from './routes/worksheets.js';
import { publicRouter } from './routes/public.js';
import { workflowsRouter } from './routes/workflows.js';
import { adminRouter, hooksRouter } from './routes/admin.js';
import { phmsaRouter } from './routes/phmsa.js';
import { outlookRouter } from './routes/outlook.js';

/** Accepted values of the X-Requested-With header (CSRF): RCPortal's SPA, and CrawfishDimple's shared components. */
const SPA_HEADERS = new Set(['RCPortal', 'CrawfishDimple']);

export async function createApp() {
  const { rateLimit } = await cd<any>('rateLimit.js'); // CrawfishDimple's limiter (one codebase)
  const app = express();
  app.set('trust proxy', 1); // Azure App Service terminates TLS at the front end
  app.disable('x-powered-by');
  const https = config.baseUrl.startsWith('https://');
  const addin = (p: string) => p.startsWith('/addin/');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    if (https) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if (addin(req.path)) {
      // the Outlook add-in task pane runs inside Outlook (desktop, web) and loads Office.js from Microsoft's CDN
      res.setHeader('Content-Security-Policy', [
        "default-src 'self'", "script-src 'self' https://appsforoffice.microsoft.com", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
        "connect-src 'self' https://*.microsoft.com https://*.office.com https://*.office365.com https://*.outlook.com", "frame-ancestors https://*.office.com https://*.office365.com https://*.outlook.com https://*.microsoft.com https://*.cloud.microsoft 'self'",
        "object-src 'none'", "base-uri 'self'",
      ].join('; '));
    } else {
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('Content-Security-Policy', [
        "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data:",
        "connect-src 'self'", "frame-src 'self' blob:", "object-src 'none'", "base-uri 'self'", "form-action 'self' https://login.microsoftonline.com", "frame-ancestors 'self'",
      ].join('; '));
    }
    next();
  });
  app.get('/healthz', (_req, res) => res.json({ ok: true, environment: config.environment, build: config.build.number, builtAt: config.build.builtAt }));

  app.use('/auth', rateLimit({ windowMs: 60_000, max: 30, name: 'auth' }));
  app.use('/api/public', rateLimit({ windowMs: 60_000, max: 120, name: 'public' }));
  app.use('/api', rateLimit({ windowMs: 60_000, max: 1200, name: 'api' }));

  // token- or key-authenticated (no cookies, so no CSRF): the scan webhook and the Outlook add-in
  app.use('/api/hooks', hooksRouter);
  app.use('/api/outlook', express.json({ limit: '30mb' }), outlookRouter);

  app.use(express.json({ limit: '20mb' }));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({
    // __Host- prefix (HTTPS): the browser only accepts the cookie from this exact host, over HTTPS, for the whole site
    name: https ? '__Host-rcportal' : 'rcportal', secret: config.sessionSecret, resave: false, saveUninitialized: false, rolling: true,
    store: new KnexSessionStore(config.sessionMaxHours * 3600_000),
    cookie: { httpOnly: true, sameSite: 'lax', secure: https, path: '/', maxAge: config.sessionIdleMinutes * 60_000 },
  }));
  app.use((req, _res, next) => {
    // absolute session lifetime (the idle timeout is the rolling cookie)
    const s: any = req.session;
    if (s?.userId && s.startedAt && Date.now() - s.startedAt > config.sessionMaxHours * 3600_000) return req.session.destroy(() => next());
    if (s?.userId && !s.startedAt) s.startedAt = Date.now();
    next();
  });
  app.use((req, res, next) => { loadUser(req, res, next).catch(next); });

  // CSRF mitigation: state-changing calls must come from our SPA (a custom header cannot be sent cross-site without CORS).
  app.use(['/api', '/auth'], (req, _res, next) => {
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) && !SPA_HEADERS.has(req.get('X-Requested-With') || '')) return next(new HttpError(403, 'Missing request header'));
    next();
  });

  app.use('/auth', authRouter);
  app.use('/api/public', publicRouter);
  app.use('/api', phmsaRouter); // /api/admin/phmsa/*, /api/admin/explorer/*, /api/phmsa/*, /api/operators/:scope/*
  app.use('/api', requireUser, jobsRouter, activitiesRouter, worksheetsRouter, workflowsRouter);
  app.use('/api/admin', adminRouter);
  app.get('/api/help/:page', (req, res, next) => {
    const f = path.join(config.helpDir, `${String(req.params.page).replace(/[^a-z0-9-]/gi, '')}.md`);
    if (!fs.existsSync(f)) return next(new HttpError(404, 'Help page not found'));
    res.type('text/markdown').send(fs.readFileSync(f, 'utf8'));
  });
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));

  const addinDist = path.join(config.clientDist, 'addin');
  if (fs.existsSync(config.clientDist)) {
    app.use(express.static(config.clientDist, { index: false, maxAge: '1h' }));
    // index.html is never cached, so a new deployment is picked up on the next page load (assets are content-hashed).
    app.get(/^\/addin\/.*/, (_req, res, next) => (fs.existsSync(addinDist) ? res.setHeader('Cache-Control', 'no-cache').sendFile(path.join(addinDist, 'taskpane.html')) : next()));
    app.get(/^\/(?!api|auth).*/, (_req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(config.clientDist, 'index.html')); });
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = err instanceof HttpError || typeof err?.status === 'number' ? err.status : err?.code === 'LIMIT_FILE_SIZE' ? 413 : 500;
    if (status >= 500) console.error(`[error] ${req.method} ${req.path}`, err);
    // refused access is part of the log (who tried what)
    if (status === 403 && req.user) void logAction(req.user, { action: 'access.denied', details: { method: req.method, path: req.path.slice(0, 300), reason: String(err?.message || '').slice(0, 300) } });
    res.status(status).json({ error: status >= 500 ? 'Unexpected server error' : err.message, details: err.details });
  });
  return app;
}
