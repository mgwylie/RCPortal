import fs from 'node:fs';
import path from 'node:path';
import knexFactory, { Knex } from 'knex';
import { config } from '../config.js';

type DbConf = typeof config.db;

/** A Knex instance for Azure SQL (managed identity or SQL login) or SQLite (development and tests). */
export function buildKnex(c: DbConf): Knex {
  if (c.client === 'mssql') {
    const m = c.mssql;
    // Knex builds tedious' "authentication" block from these top-level keys.
    const connection: any = {
      server: m.server, database: m.database, connectionTimeout: 60000, requestTimeout: 120000,
      options: { encrypt: true, trustServerCertificate: m.trustServerCertificate },
    };
    if (m.auth === 'msi') {
      connection.type = 'azure-active-directory-msi-app-service';
      if (m.msiClientId) connection.clientId = m.msiClientId;
    } else { connection.user = m.user; connection.password = m.password; }
    return knexFactory({
      client: 'mssql', connection,
      pool: { min: 0, max: 15, propagateCreateError: false, acquireTimeoutMillis: 180000, createTimeoutMillis: 70000, createRetryIntervalMillis: 3000, idleTimeoutMillis: 60000 },
    });
  }
  if (c.sqliteFile !== ':memory:') fs.mkdirSync(path.dirname(c.sqliteFile), { recursive: true });
  return knexFactory({ client: 'better-sqlite3', connection: { filename: c.sqliteFile }, useNullAsDefault: true, pool: { min: 1, max: 1 } });
}

export const db = buildKnex(config.db);

export async function insertId(table: string, row: Record<string, unknown>, trx: Knex | Knex.Transaction = db): Promise<number> {
  const res: any[] = await trx(table).insert(row).returning('id');
  const first = res[0];
  return typeof first === 'object' ? Number(first.id) : Number(first);
}

export const json = {
  parse<T = any>(s: unknown, fallback: T): T {
    if (s === null || s === undefined || s === '') return fallback;
    if (typeof s === 'object') return s as T;
    try { return JSON.parse(String(s)) as T; } catch { return fallback; }
  },
  str(v: unknown): string { return JSON.stringify(v ?? null); },
};

export const now = () => new Date();
