import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Where RCPortal finds CrawfishDimple's compiled server code (npm run shared:fetch && npm run shared:build), and the
 * module hook that lets that code run inside RCPortal. See docs/DESIGN.md §6 "One PHMSA codebase".
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const ext = import.meta.url.endsWith('.ts') ? '.ts' : '.js';

export const CD_DIST = path.resolve(process.env.CRAWFISHDIMPLE_DIST || path.join(here, '..', '..', '..', 'shared', 'crawfishdimple', 'server', 'dist'));
const CD_DIST_URL = pathToFileURL(CD_DIST).href + '/';
export const cdUrl = (rel: string) => new URL(rel, CD_DIST_URL).href;
export const cdAvailable = () => fs.existsSync(path.join(CD_DIST, 'phmsa', 'pipelineForms.js'));

let installed = false;
/** Must run before the first CrawfishDimple module is imported. */
export function installCdHook() {
  if (installed) return;
  installed = true;
  const adapter = (n: string) => new URL(`./adapters/${n}${ext}`, import.meta.url).href;
  register(new URL('./cdLoader.mjs', import.meta.url), {
    data: { cdDist: CD_DIST_URL, redirects: { 'config.js': adapter('config'), 'middleware.js': adapter('middleware'), 'audit.js': adapter('audit') } },
  });
}

/** Imports a CrawfishDimple module (path relative to its server/dist, e.g. 'phmsa/incidents.js'). */
export async function cd<T = any>(rel: string): Promise<T> {
  if (!cdAvailable()) throw Object.assign(new Error('The CrawfishDimple PHMSA code is not installed (npm run shared:fetch && npm run shared:build).'), { status: 503 });
  installCdHook();
  return import(cdUrl(rel)) as Promise<T>;
}
