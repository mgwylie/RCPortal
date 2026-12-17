/**
 * Node module resolve hook (registered by bridge.ts before any CrawfishDimple module is loaded).
 *
 * CrawfishDimple's PHMSA, data-explorer and document-engine modules run unchanged inside RCPortal. Three of the
 * modules they import are replaced by RCPortal adapters when – and only when – the import comes from CrawfishDimple
 * code: config.js (its database settings point at the PHMSA database), middleware.js (RCPortal's errors and
 * access rules) and audit.js (RCPortal's activity log). Everything else resolves normally.
 */
let cdDist = '';
let redirects = {};

export async function initialize(data) {
  cdDist = data.cdDist;
  redirects = data.redirects;
}

export async function resolve(specifier, context, nextResolve) {
  const r = await nextResolve(specifier, context);
  const parent = context.parentURL || '';
  if (cdDist && parent.startsWith(cdDist) && r.url.startsWith(cdDist)) {
    const target = redirects[r.url.slice(cdDist.length)];
    if (target) return { url: target, shortCircuit: true };
  }
  return r;
}
