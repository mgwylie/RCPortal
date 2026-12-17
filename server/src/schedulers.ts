import { config } from './config.js';
import { cd } from './phmsa/bridge.js';
import { syncIfStale } from './nav/sync.js';
import { runTicklers } from './services/ticklers.js';
import { pollScanResults } from './storage/scan.js';

/**
 * Background work (one App Service instance is assumed for the timers; all of them are safe to run twice):
 *  - Navision job/task/team refresh (every NAV_SYNC_HOURS, or at start when stale)
 *  - ticklers (client reminders and RCP alerts) every 15 minutes
 *  - malware-scan results of staged uploads every minute (in addition to the Event Grid webhook)
 *  - CrawfishDimple's weekly PHMSA import (only when RCPortal owns the PHMSA database)
 */
export function startSchedulers() {
  const every = (name: string, ms: number, fn: () => Promise<unknown>) => {
    let busy = false;
    const run = async () => { if (busy) return; busy = true; try { await fn(); } catch (e) { console.error(`[scheduler] ${name}`, e); } finally { busy = false; } };
    setTimeout(run, 5_000).unref();
    setInterval(run, ms).unref();
  };
  every('navision', 15 * 60_000, () => syncIfStale());
  every('ticklers', 15 * 60_000, () => runTicklers());
  every('scan', 60_000, () => pollScanResults());
  if (config.phmsaDb.mode === 'owned' && config.phmsaDb.weeklyImport) {
    void (async () => {
      const inc = await cd<any>('phmsa/incidents.js');
      const sch = await cd<any>('phmsa/schedule.js');
      inc.loadBundledIncidentsOnce().catch((e: any) => console.error('[incidents] bundled load failed', e)).finally(() => sch.startScheduler());
    })();
  }
}
