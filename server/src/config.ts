import path from 'node:path';
import fs from 'node:fs';

const env = process.env;
const bool = (v: string | undefined, d = false) => (v === undefined || v === '' ? d : /^(1|true|yes)$/i.test(v));
const list = (v: string | undefined) => (v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

function readBuildInfo(): { number: string; builtAt: string | null; commit: string | null; branch: string | null } {
  try {
    const j = JSON.parse(fs.readFileSync(path.resolve('build-info.json'), 'utf8'));
    return { number: String(j.number ?? 'unknown'), builtAt: j.builtAt ?? null, commit: j.commit ?? null, branch: j.branch ?? null };
  } catch {
    return { number: 'dev', builtAt: null, commit: null, branch: null };
  }
}

/**
 * All settings come from environment variables (App Service application settings, Key Vault references for
 * secrets). Test and production are two App Services with the same variable names; only the values differ – and the
 * Navision settings are deliberately the same in both (the portal only reads from Navision).
 */
export const config = {
  build: readBuildInfo(),
  /** 'test' or 'production' – shown in the page header (test pages carry a TEST banner) and in e-mails. */
  environment: (env.RCPORTAL_ENVIRONMENT || (env.NODE_ENV === 'production' ? 'production' : 'development')) as 'development' | 'test' | 'production',
  port: Number(env.PORT || 8080),
  nodeEnv: env.NODE_ENV || 'development',
  baseUrl: (env.BASE_URL || `http://localhost:${env.PORT || 8080}`).replace(/\/$/, ''),
  sessionSecret: env.SESSION_SECRET || 'dev-only-insecure-secret-change-me',
  sessionIdleMinutes: Number(env.SESSION_IDLE_MINUTES || 60),
  sessionMaxHours: Number(env.SESSION_MAX_HOURS || 10),

  /** 'entra' = Microsoft sign-in; 'dev' = e-mail-only sign-in for local development and automated tests ONLY. */
  authMode: (env.AUTH_MODE || 'dev') as 'entra' | 'dev',
  entra: {
    clientId: env.ENTRA_CLIENT_ID || '',
    clientSecret: env.ENTRA_CLIENT_SECRET || '',
    /** RCP's own Microsoft Entra tenant: accounts from it with an RCP e-mail domain are RCP users. */
    rcpTenantId: (env.ENTRA_TENANT_ID || '').toLowerCase(),
    /** Authority for client (external) Microsoft sign-in: 'organizations' (work/school accounts) or 'common' (also personal). */
    externalAuthority: env.ENTRA_EXTERNAL_AUTHORITY || 'organizations',
    /** Outlook add-in: the Application ID URI exposed by the app registration (api://<host>/<client id>). */
    addinAudience: env.ENTRA_ADDIN_AUDIENCE || '',
  },
  /** E-mail domains of RCP staff (an RCP user who is also a job contact gets the client mode as well). */
  rcpDomains: list(env.RCP_EMAIL_DOMAINS || 'rcp.com'),
  bootstrapAdmins: list(env.BOOTSTRAP_ADMIN_EMAILS),
  /** Administrators see every job (audited); otherwise they see only the jobs they are on, like everyone else. */
  adminsSeeAllJobs: bool(env.ADMINS_SEE_ALL_JOBS, true),

  db: {
    client: (env.DB_CLIENT || 'sqlite') as 'mssql' | 'sqlite',
    sqliteFile: env.SQLITE_FILE || path.resolve('data', 'rcportal.sqlite'),
    mssql: {
      server: env.SQL_SERVER || '',
      database: env.SQL_DATABASE || '',
      user: env.SQL_USER || '',
      password: env.SQL_PASSWORD || '',
      auth: (env.SQL_AUTH || 'sql') as 'sql' | 'msi',
      msiClientId: env.SQL_MSI_CLIENT_ID || undefined,
      trustServerCertificate: bool(env.SQL_TRUST_SERVER_CERTIFICATE, false),
    },
  },

  /**
   * The PHMSA database used by the CrawfishDimple PHMSA code. 'shared' = CrawfishDimple's own database (one copy of
   * the PHMSA data for both applications; CrawfishDimple owns its schema and the weekly import); 'owned' = a database
   * of RCPortal's own, migrated and imported by RCPortal.
   */
  phmsaDb: {
    mode: (env.PHMSA_DB_MODE || 'owned') as 'owned' | 'shared',
    client: (env.PHMSA_DB_CLIENT || env.DB_CLIENT || 'sqlite') as 'mssql' | 'sqlite',
    sqliteFile: env.PHMSA_SQLITE_FILE || path.resolve('data', 'phmsa.sqlite'),
    mssql: {
      server: env.PHMSA_SQL_SERVER || env.SQL_SERVER || '',
      database: env.PHMSA_SQL_DATABASE || '',
      user: env.PHMSA_SQL_USER || env.SQL_USER || '',
      password: env.PHMSA_SQL_PASSWORD || env.SQL_PASSWORD || '',
      auth: (env.PHMSA_SQL_AUTH || env.SQL_AUTH || 'sql') as 'sql' | 'msi',
      msiClientId: env.PHMSA_SQL_MSI_CLIENT_ID || env.SQL_MSI_CLIENT_ID || undefined,
      trustServerCertificate: bool(env.SQL_TRUST_SERVER_CERTIFICATE, false),
    },
    /** Off by default when the database is shared (CrawfishDimple runs the weekly import). */
    weeklyImport: bool(env.PHMSA_WEEKLY_IMPORT, (env.PHMSA_DB_MODE || 'owned') === 'owned' && env.NODE_ENV !== 'test'),
  },

  /** Navision API – the same variables (and values) as RCPTime2026 (TimeEntry2026 server/services/navSync.js). */
  nav: {
    apiUrl: (env.NAV_API_URL || '').replace(/\/+$/, ''),
    apiMap: env.NAV_API_MAP || '',
    bearerToken: env.NAV_BEARER_TOKEN || '',
    useAltSql: (env.UseAltSQLforAPIcalls || '').toLowerCase() === 'true',
    /** 'api' = the Navision API; 'fake' = built-in sample jobs and contacts (development and tests). */
    mode: (env.NAV_MODE || (env.NAV_API_URL ? 'api' : 'fake')) as 'api' | 'fake',
    syncHours: Number(env.NAV_SYNC_HOURS || 4),
    domainPrefix: env.NAV_DOMAIN_PREFIX || 'RCPINC',
  },

  /** 'graph' = SharePoint through Microsoft Graph with the user's own access; 'local' = a folder (development/tests). */
  sharePointMode: (env.SHAREPOINT_MODE || ((env.AUTH_MODE || 'dev') === 'entra' ? 'graph' : 'local')) as 'graph' | 'local',
  sharePointLocalRoot: env.SHAREPOINT_LOCAL_ROOT || path.resolve('data', 'sharepoint'),

  storage: {
    kind: (env.STORAGE_KIND || 'local') as 'azure' | 'local',
    localRoot: env.STORAGE_LOCAL_ROOT || path.resolve('data', 'blobs'),
    accountUrl: env.AZURE_STORAGE_ACCOUNT_URL || '',
    connectionString: env.AZURE_STORAGE_CONNECTION_STRING || '',
    stagingContainer: env.STORAGE_STAGING_CONTAINER || 'staging',
    sharedContainer: env.STORAGE_SHARED_CONTAINER || 'shared',
    msiClientId: env.STORAGE_MSI_CLIENT_ID || undefined,
  },
  /** 'defender' = Microsoft Defender for Storage on-upload malware scanning; 'none' = development (EICAR test string still caught). */
  scanMode: (env.SCAN_MODE || 'none') as 'defender' | 'none',
  /** Shared secret in the Event Grid subscription URL that reports scan results (optional; tags are polled anyway). */
  scanWebhookKey: env.SCAN_WEBHOOK_KEY || '',
  maxUploadMb: Number(env.MAX_UPLOAD_MB || 100),

  mail: {
    /** Automated e-mail (reminders, sign-in links, alerts): 'graph-mailbox' | 'acs' | 'log'. */
    provider: (env.MAIL_PROVIDER || 'log') as 'graph-mailbox' | 'acs' | 'log',
    /** Shared mailbox for automated e-mail (graph-mailbox), e.g. portal@rcp.com. */
    mailbox: env.MAIL_SHARED_MAILBOX || '',
    acsEndpoint: env.ACS_ENDPOINT || '',
    acsConnectionString: env.ACS_CONNECTION_STRING || '',
    acsSender: env.ACS_SENDER || '',
    replyTo: env.MAIL_REPLY_TO || '',
  },

  linkLifetime: {
    magicMinutes: Number(env.MAGIC_LINK_MINUTES || 20),
    worksheetDays: Number(env.WORKSHEET_LINK_DAYS || 60),
  },

  clientDist: env.CLIENT_DIST || (fs.existsSync(path.resolve('public')) ? path.resolve('public') : path.resolve('..', 'client', 'dist')),
  helpDir: env.HELP_DIR || (fs.existsSync(path.resolve('help')) ? path.resolve('help') : path.resolve('..', 'docs', 'help')),
  addinOrigin: (env.OUTLOOK_ADDIN_URL || '').replace(/\/+$/, ''),
  /** Background work (Navision sync, ticklers, scan polling): on by default, off in tests. */
  schedulers: bool(env.SCHEDULERS, env.NODE_ENV !== 'test'),
};

export function isRcpEmail(email: string): boolean {
  const d = String(email || '').toLowerCase().split('@')[1] || '';
  return config.rcpDomains.includes(d);
}

/** Problems that stop a production start (insecure or incomplete settings). */
export function productionProblems(c = config): string[] {
  if (c.nodeEnv !== 'production') return [];
  const p: string[] = [];
  if (c.authMode !== 'entra') p.push('AUTH_MODE must be "entra".');
  if (!env.SESSION_SECRET || c.sessionSecret.length < 32) p.push('SESSION_SECRET must be a random value of at least 32 characters.');
  if (/^@Microsoft\.KeyVault\(/i.test(c.sessionSecret + c.entra.clientSecret + c.nav.bearerToken)) p.push('A Key Vault reference was not resolved (web app identity access to the key vault).');
  if (!c.baseUrl.startsWith('https://')) p.push('BASE_URL must be https://.');
  if (!c.entra.clientId || !c.entra.clientSecret || !c.entra.rcpTenantId) p.push('ENTRA_CLIENT_ID, ENTRA_CLIENT_SECRET and ENTRA_TENANT_ID are required.');
  if (c.db.client !== 'mssql') p.push('DB_CLIENT must be mssql.');
  if (c.storage.kind !== 'azure') p.push('STORAGE_KIND must be azure.');
  if (c.scanMode !== 'defender') p.push('SCAN_MODE must be defender (client files must be malware-scanned).');
  if (c.nav.mode !== 'api') p.push('NAV_API_URL and NAV_BEARER_TOKEN are required.');
  if (c.sharePointMode !== 'graph') p.push('SHAREPOINT_MODE must be graph.');
  if (c.mail.provider === 'log') p.push('MAIL_PROVIDER must be graph-mailbox or acs.');
  return p;
}
