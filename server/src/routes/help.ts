import { Router } from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { ah, HttpError } from '../errors.js';
import { CD_DIST } from '../phmsa/bridge.js';

/**
 * Help articles (Markdown with front matter, the same format and API as CrawfishDimple's help, so its Help page is
 * reused): RCPortal's own docs/help, plus CrawfishDimple's PHMSA articles (one copy of the PHMSA documentation).
 * Front matter: title, order, audience (all | rcp | admin).
 */
const CD_HELP = path.resolve(CD_DIST, '..', '..', 'docs', 'help');
const CD_ARTICLES = ['phmsa-filings', 'phmsa-definitions', 'admin-data-explorer', 'admin-phmsa-import'];
interface Article { slug: string; title: string; order: number; audience: string; body: string }
let cache: Article[] | null = null;

async function read(dir: string, only?: string[]) {
  const files = (await fs.readdir(dir).catch(() => [])).filter((f) => f.endsWith('.md') && (!only || only.includes(f.replace(/\.md$/, ''))));
  const out: Article[] = [];
  for (const f of files) {
    const raw = await fs.readFile(path.join(dir, f), 'utf8');
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
    const fm: Record<string, string> = {};
    if (m) for (const l of m[1].split(/\r?\n/)) { const i = l.indexOf(':'); if (i > 0) fm[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }
    out.push({ slug: f.replace(/\.md$/, ''), title: fm.title || f, order: Number(fm.order || 99), audience: only ? 'rcp' : fm.audience || 'all', body: m ? raw.slice(m[0].length) : raw });
  }
  return out;
}
async function articles() {
  if (cache && config.nodeEnv === 'production') return cache;
  const own = await read(config.helpDir);
  const cd = (await read(CD_HELP, CD_ARTICLES)).filter((a) => !own.some((o) => o.slug === a.slug)).map((a) => ({ ...a, order: 50 + a.order / 100, audience: a.slug.startsWith('admin-phmsa') ? 'admin' : 'rcp' }));
  cache = [...own, ...cd].sort((a, b) => a.order - b.order);
  return cache;
}
const visible = (a: Article, u: any) => a.audience === 'all' || (a.audience === 'rcp' && u?.kind === 'rcp' && u.mode === 'rcp') || (a.audience === 'admin' && u?.isAdmin && u.mode === 'rcp');

export const helpRouter = Router();
helpRouter.get('/help', ah(async (req, res) => {
  res.json((await articles()).filter((a) => visible(a, req.user)).map(({ body, ...a }) => ({ ...a, excerpt: body.replace(/[#*`>|_-]/g, '').trim().slice(0, 160) })));
}));
helpRouter.get('/help/search', ah(async (req, res) => {
  const q = String(req.query.q || '').toLowerCase().trim();
  res.json(q ? (await articles()).filter((a) => visible(a, req.user) && (a.title + ' ' + a.body).toLowerCase().includes(q)).map((a) => ({ slug: a.slug, title: a.title })) : []);
}));
helpRouter.get('/help/:slug', ah(async (req, res) => {
  const a = (await articles()).find((x) => x.slug === req.params.slug);
  if (!a || !visible(a, req.user)) throw new HttpError(404, 'Help article not found');
  res.json(a);
}));
