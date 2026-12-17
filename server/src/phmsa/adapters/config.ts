/**
 * Replaces CrawfishDimple's config.js for CrawfishDimple code running inside RCPortal: CrawfishDimple's own settings
 * (PHMSA download locations, limits, schedule – same environment variable names), except the database, which is
 * RCPortal's PHMSA database (PHMSA_DB_* settings), and the weekly import, which RCPortal turns off when the database
 * is shared with CrawfishDimple.
 */
import { config as rp } from '../../config.js';
import { cdUrl } from '../bridge.js';

const real = (await import(cdUrl('config.js'))).config;

export const config = {
  ...real,
  db: { client: rp.phmsaDb.client, sqliteFile: rp.phmsaDb.sqliteFile, mssql: rp.phmsaDb.mssql },
  phmsa: { ...real.phmsa, weeklyImport: rp.phmsaDb.weeklyImport },
  adminCanViewOperatorData: false,
};
export function assertProductionConfig(): string[] { return []; }
