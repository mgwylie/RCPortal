import { db } from './db/knex.js';
import { config } from './config.js';

/** Administrator settings (Admin › Settings). Defaults apply until an administrator changes them. */
export const SETTINGS = {
  /** Subfolder of the job's SharePoint folder (from Navision) that portal data is saved in (requirement 20). */
  clientDataSubfolder: { key: 'clientDataSubfolderName', label: 'Client data subfolder name', def: () => (config.environment === 'production' ? 'Client Portal' : 'Client Portal (TEST)') },
  /** Save each activity's files in its own subfolder ("A123 Title") under the client data subfolder. */
  activitySubfolders: { key: 'activitySubfolders', label: 'One subfolder per activity', def: () => 'true' },
  /** New job contacts have portal access until an RCP user turns it off (false = must be turned on). */
  contactAccessDefault: { key: 'contactAccessDefault', label: 'Job contacts have portal access unless turned off', def: () => 'false' },
  /** Which Navision job task field is the "task line type" workflows attach to. */
  taskTypeField: { key: 'taskTypeField', label: 'Job task field used as task line type', def: () => 'TaskType' },
  /** Days a worksheet is due after it is sent when its workflow does not say. */
  defaultDueDays: { key: 'defaultDueDays', label: 'Default days to respond', def: () => '14' },
  /** Text added to the end of every automated e-mail. */
  emailFooter: { key: 'emailFooter', label: 'Automated e-mail footer', def: () => 'RCP client portal' },
  /** Show files in the job folder outside the client data subfolder as unattached files (requirement 21). */
  listWholeJobFolder: { key: 'listWholeJobFolder', label: 'List the whole job folder (not only the client data subfolder)', def: () => 'true' },
} as const;
export type SettingName = keyof typeof SETTINGS;

const cache = new Map<string, { v: string; at: number }>();
export async function getSetting(name: SettingName): Promise<string> {
  const s = SETTINGS[name];
  const c = cache.get(s.key);
  if (c && Date.now() - c.at < 30_000) return c.v;
  const row = await db('app_settings').where({ key: s.key }).first();
  const v = row?.value ?? s.def();
  cache.set(s.key, { v, at: Date.now() });
  return v;
}
export const getBool = async (name: SettingName) => /^(1|true|yes)$/i.test(await getSetting(name));
export async function setSetting(name: SettingName, value: string | null, userId?: number) {
  const s = SETTINGS[name];
  cache.delete(s.key);
  if (value === null || value === '') { await db('app_settings').where({ key: s.key }).delete(); return; }
  if (await db('app_settings').where({ key: s.key }).first()) await db('app_settings').where({ key: s.key }).update({ value, updated_by: userId ?? null, updated_at: new Date() });
  else await db('app_settings').insert({ key: s.key, value, updated_by: userId ?? null, updated_at: new Date() });
}
export async function allSettings() {
  const out: Record<string, { label: string; value: string; isDefault: boolean }> = {};
  for (const [name, s] of Object.entries(SETTINGS)) {
    const row = await db('app_settings').where({ key: s.key }).first();
    out[name] = { label: s.label, value: row?.value ?? s.def(), isDefault: !row };
  }
  return out;
}
