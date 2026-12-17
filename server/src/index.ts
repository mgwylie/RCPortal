import { config, productionProblems } from './config.js';
import { installCdHook, cd, cdAvailable } from './phmsa/bridge.js';

// CrawfishDimple's PHMSA code runs with RCPortal's config, middleware and audit (phmsa/adapters) – before any import of it.
installCdHook();

const problems = config.environment === 'production' || config.nodeEnv === 'production' ? productionProblems() : [];
if (problems.length) {
  for (const p of problems) console.error(`[config] ${p}`);
  console.error('Refusing to start with these settings – see docs/DEPLOYMENT.md.');
  process.exit(1);
}
if (!cdAvailable()) {
  console.error('The shared CrawfishDimple code is not installed: run "npm run shared:fetch && npm run shared:build" (the build pipeline does this).');
  process.exit(1);
}

const { db } = await import('./db/knex.js');
const { runMigrations } = await import('./db/migrations.js');
const { seedWorkflows } = await import('./workflows/seed.js');
const { createApp } = await import('./app.js');
const { startSchedulers } = await import('./schedulers.js');

// The databases may still be resuming (serverless auto-pause) when the app starts: retry for a few minutes.
for (let attempt = 1; ; attempt++) {
  try {
    await runMigrations(db);
    await seedWorkflows();
    // RCPortal's own PHMSA database: CrawfishDimple's schema (shared code), migrated here.
    const cdDb = (await cd<any>('db/knex.js')).db;
    await (await cd<any>('db/migrations.js')).runMigrations(cdDb);
    await (await cd<any>('services/explorer.js')).seedReports();
    void (await cd<any>('services/explorerChoices.js')).ensureChoices().catch((e: any) => console.error('[explorer] choices', e));
    break;
  } catch (e: any) {
    const msg = String(e?.message || e);
    if (attempt >= 6) {
      if (/Login failed/i.test(msg)) console.error('Database login failed. Check that the web app\'s managed identity has been granted access (docs/DEPLOYMENT.md, infra/grant-sql-access.sql) and that SQL_AUTH=msi.');
      throw e;
    }
    console.warn(`[startup] database not available yet (attempt ${attempt}/6): ${msg} – retrying in 20 s`);
    await new Promise((r) => setTimeout(r, 20_000));
  }
}
if (config.schedulers) startSchedulers();
(await createApp()).listen(config.port, () => console.log(`RCPortal ${config.environment} build ${config.build.number} listening on ${config.port} (auth=${config.authMode}, db=${config.db.client}, nav=${config.nav.mode}, sharepoint=${config.sharePointMode}, storage=${config.storage.kind}, scan=${config.scanMode}, mail=${config.mail.provider})`));
