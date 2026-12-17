import { Router, Request, Response, NextFunction } from 'express';
import { db as portalDb, json } from '../db/knex.js';
import { config } from '../config.js';
import { ah, HttpError } from '../errors.js';
import { cd, cdAvailable } from '../phmsa/bridge.js';
import { jobAccess } from '../access.js';
import { logAction } from '../log.js';
import { requireAdmin, requireRcp, requireUser } from './guards.js';

/**
 * PHMSA (requirements 16 and 17), served by CrawfishDimple's own code (one codebase – see DESIGN §6):
 *
 *  - /api/admin/phmsa/*, /api/admin/jobs/:id – CrawfishDimple's admin router itself, limited to its PHMSA data routes
 *    (downloads, imports, history) and to administrators. All of RCPortal's other admin routes are RCPortal's own.
 *  - /api/admin/explorer/* – CrawfishDimple's data explorer router, for every RCP user (RCP mode).
 *  - /api/phmsa/operators?q= – operator search for RCP users; drill down with the operator scopes below.
 *  - /api/operators/:scope/phmsa-* – the endpoints CrawfishDimple's "PHMSA filings" page calls, where the scope is
 *    "j-<jobNo>" (the job's PHMSA operator IDs – RCP users and the job's client contacts) or "p-<operatorId>" (any
 *    PHMSA operator ID – RCP users). The PDFs and lists are produced by CrawfishDimple's functions; only the scoping
 *    is RCPortal's (CrawfishDimple scopes by its own operators table).
 */
export const phmsaRouter = Router();

const unavailable = (_req: Request, _res: Response, next: NextFunction) => next(cdAvailable() ? undefined : new HttpError(503, 'PHMSA data is not installed on this server (npm run shared:fetch && npm run shared:build).'));

/** CrawfishDimple's routes record the user id of their own database (imports, saved reports). */
const cdIds = new Map<string, number | null>();
export async function cdUserId(email: string, name: string): Promise<number | null> {
  const key = email.toLowerCase();
  if (cdIds.has(key)) return cdIds.get(key)!;
  const { db } = await cd<any>('db/knex.js');
  let u = await db('users').where({ email: key }).first();
  if (!u) {
    await db('users').insert({ email: key, display_name: name, is_admin: false, is_active: true, created_at: new Date() });
    u = await db('users').where({ email: key }).first();
  }
  cdIds.set(key, u?.id ?? null);
  return u?.id ?? null;
}
const asCdUser = ah(async (req, _res, next) => {
  req.user = { ...req.user!, id: (await cdUserId(req.user!.email, req.user!.name)) as any };
  next();
});

/**
 * CrawfishDimple's source code (built into RCPortal – there is no connection to the CrawfishDimple application) keeps
 * its PHMSA download/import endpoints in the same Express router as its own administration (its users, operators,
 * assessment workflows, …). RCPortal mounts that router for its PHMSA admin page, so only the PHMSA paths may reach
 * it; everything else under /api/admin is RCPortal's own. Removing this filter needs a change in CrawfishDimple's
 * repository: export the PHMSA endpoints as their own router (see docs/DESIGN.md §6).
 */
const CD_ADMIN_PATHS = [/^\/phmsa(\/|$)/, /^\/jobs\/\d+$/];
let cdAdmin: Router | null = null;
let cdExplorer: Router | null = null;
async function routers() {
  if (!cdAdmin) cdAdmin = (await cd<any>('routes/admin.js')).adminRouter;
  if (!cdExplorer) cdExplorer = (await cd<any>('routes/explorer.js')).explorerRouter;
  return { admin: cdAdmin!, explorer: cdExplorer! };
}

phmsaRouter.use('/admin/explorer', unavailable, requireRcp, asCdUser, ah(async (req, res, next) => { (await routers()).explorer(req, res, next); }));
phmsaRouter.use('/admin', (req, res, next) => {
  if (!CD_ADMIN_PATHS.some((r) => r.test(req.path))) return next('router'); // RCPortal's own admin routes
  next();
}, unavailable, requireAdmin, asCdUser, ah(async (req, res, next) => { (await routers()).admin(req, res, next); }));

// ------------------------------------------------------------------ operator search (RCP users)
phmsaRouter.get('/phmsa/operators', unavailable, requireRcp, ah(async (req, res) => {
  const { db } = await cd<any>('db/knex.js');
  const s = String(req.query.q || '').trim();
  if (s.length < 2) return res.json([]);
  const rows = await db('phmsa_reports').select('phmsa_operator_id').max({ name: 'operator_name' }).max({ last: 'report_year' }).min({ first: 'report_year' }).count({ reports: 'id' })
    .where((w: any) => w.where('operator_name', 'like', `%${s.toUpperCase()}%`).orWhere('phmsa_operator_id', s)).groupBy('phmsa_operator_id').orderBy('name').limit(100);
  const states = await db('phmsa_reports').whereIn('phmsa_operator_id', rows.map((r: any) => r.phmsa_operator_id)).distinct('phmsa_operator_id', 'state');
  const jobs = await portalDb('job_operator_ids as o').join('nav_jobs as j', 'j.job_no', 'o.job_no').whereIn('o.phmsa_operator_id', rows.map((r: any) => String(r.phmsa_operator_id))).select('o.phmsa_operator_id', 'j.job_no', 'j.description');
  res.json(rows.map((r: any) => ({
    operatorId: String(r.phmsa_operator_id), name: r.name, firstYear: r.first, lastYear: r.last, reports: Number(r.reports),
    states: states.filter((x: any) => x.phmsa_operator_id === r.phmsa_operator_id).map((x: any) => x.state).filter(Boolean),
    jobs: jobs.filter((j: any) => String(j.phmsa_operator_id) === String(r.phmsa_operator_id)).map((j: any) => ({ jobNo: j.job_no, description: j.description })),
  })));
}));

// ------------------------------------------------------------------ operator-scoped filings (CrawfishDimple's PhmsaFilings page)
async function scopeIds(req: Request): Promise<{ ids: string[]; label: string; jobNo?: string }> {
  const scope = String(req.params.scope || '');
  if (scope.startsWith('j-')) {
    const access = await jobAccess(req.user, scope.slice(2));
    const ids = (await portalDb('job_operator_ids').where({ job_no: access.jobNo }).orderBy('phmsa_operator_id')).map((r: any) => String(r.phmsa_operator_id));
    const j = await portalDb('nav_jobs').where({ job_no: access.jobNo }).first();
    return { ids, label: j?.customer_name || access.jobNo, jobNo: access.jobNo };
  }
  if (scope.startsWith('p-')) {
    if (req.user?.kind !== 'rcp' || req.user.mode !== 'rcp') throw new HttpError(403, 'RCP users only');
    const id = scope.slice(2);
    if (!/^\d{1,10}$/.test(id)) throw new HttpError(400, 'Not a PHMSA operator ID');
    return { ids: [id], label: `PHMSA operator ${id}` };
  }
  throw new HttpError(404, 'Not found');
}
const pdfOut = (res: Response, bytes: Uint8Array | Buffer, file: string) => {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${file.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
  res.send(Buffer.from(bytes));
};
const ops = Router({ mergeParams: true });
phmsaRouter.use('/operators/:scope', unavailable, requireUser, ops);

ops.get('/', ah(async (req, res) => {
  const s = await scopeIds(req);
  res.json({ operator: { id: req.params.scope, name: s.label }, phmsaIds: s.ids.map((phmsa_operator_id) => ({ phmsa_operator_id })), systems: [] });
}));
ops.get('/phmsa-reports', ah(async (req, res) => {
  const { ids } = await scopeIds(req);
  if (!ids.length) return res.json([]);
  const { db } = await cd<any>('db/knex.js');
  res.json(await db('phmsa_reports').whereIn('phmsa_operator_id', ids).select('id', 'report_year', 'phmsa_operator_id', 'state', 'commodity', 'operator_name', 'updated_at').orderBy([{ column: 'report_year', order: 'desc' }, 'phmsa_operator_id']));
}));
/** An annual report on its PHMSA form – the same rendering as CrawfishDimple's explorer ("phmsa_reports:<id>"). */
ops.get('/phmsa-reports/:reportId/pdf', ah(async (req, res) => {
  const s = await scopeIds(req);
  const { db } = await cd<any>('db/knex.js');
  const r = await db('phmsa_reports').where({ id: Number(req.params.reportId) }).first();
  if (!r || !s.ids.includes(String(r.phmsa_operator_id))) throw new HttpError(404, 'Report not found');
  if (req.query.layout === 'table' || !(await cd<any>('phmsa/formOverlay.js')).formsAvailable()) {
    const { renderPdf } = await cd<any>('engine/render.js');
    const { annualReportSections } = await cd<any>('phmsa/reportPdf.js');
    const data = json.parse<Record<string, any>>(r.data_json, {});
    const pdf = await renderPdf({ title: `Gas Distribution Annual Report ${r.report_year}`, subtitle: `${r.operator_name}\nPHMSA operator ID ${r.phmsa_operator_id}${r.state ? ` · ${r.state}` : ''}\nRecreated from PHMSA's published data`, stamp: 'RCPortal · recreated from PHMSA data – not the official filing', sections: annualReportSections(data), landscape: true });
    pdfOut(res, pdf, `PHMSA_annual_report_${r.phmsa_operator_id}_${r.report_year}.pdf`);
  } else {
    const { recordPdf } = await cd<any>('phmsa/pipelineForms.js');
    const { pdf, file } = await recordPdf(`phmsa_reports:${r.id}`);
    pdfOut(res, pdf, file);
  }
  await logAction(req.user, { action: 'phmsa:viewAnnualReport', jobNo: s.jobNo, clientVisible: false, details: { reportId: r.id, operatorId: r.phmsa_operator_id, year: r.report_year } });
}));
ops.get('/phmsa-incidents', ah(async (req, res) => {
  const { incidentsFor } = await cd<any>('phmsa/incidents.js');
  res.json(await incidentsFor((await scopeIds(req)).ids));
}));
ops.get('/phmsa-incidents.pdf', ah(async (req, res) => {
  const s = await scopeIds(req);
  const { incidentsFor } = await cd<any>('phmsa/incidents.js');
  const { renderPdf } = await cd<any>('engine/render.js');
  const { incidentListSections } = await cd<any>('phmsa/reportPdf.js');
  const pdf = await renderPdf({ title: 'PHMSA Incident Reports', subtitle: `${s.label}\nPHMSA operator ID(s) ${s.ids.join(', ') || '—'}`, stamp: 'RCPortal · from PHMSA gas distribution incident data', sections: incidentListSections(await incidentsFor(s.ids), 'Summary'), landscape: true });
  pdfOut(res, pdf, 'PHMSA_incidents.pdf');
}));
ops.get('/phmsa-incidents/:report/pdf', ah(async (req, res) => {
  const s = await scopeIds(req);
  const { incidentReport } = await cd<any>('phmsa/incidents.js');
  const r = await incidentReport(String(req.params.report), s.ids);
  if (!r) throw new HttpError(404, 'Incident report not found');
  const { recordPdf } = await cd<any>('phmsa/pipelineForms.js');
  const { pdf, file } = await recordPdf(`phmsa_incidents:${r.id}`);
  await logAction(req.user, { action: 'phmsa:viewIncidentReport', jobNo: s.jobNo, details: { report: req.params.report } });
  pdfOut(res, pdf, file);
}));
ops.get('/phmsa-advisories', ah(async (_req, res) => {
  const { advisoryList } = await cd<any>('phmsa/advisories.js');
  res.json(await advisoryList());
}));
