import { cd } from './bridge.js';
import { allItems, Definition, PhmsaMap } from '../workflows/definition.js';
import { phmsaKey } from '../workflows/engine.js';

/**
 * PHMSA values for workflow items mapped to PHMSA fields (requirement 6f), read from the PHMSA tables of
 * CrawfishDimple's schema: gas distribution annual reports (phmsa_reports) and the other annual datasets
 * (annual_reports, report level). Several records of one operator ID and year (states, commodities) are added up
 * for numeric fields; text fields take the first.
 */
const parse = (s: any) => { try { return typeof s === 'string' ? JSON.parse(s) : s || {}; } catch { return {}; } };

export async function phmsaValues(def: Definition, operatorIds: string[]): Promise<Record<string, any>> {
  const maps: PhmsaMap[] = allItems(def).flatMap((i) => [i.phmsa, ...(i.columns || []).map((c) => c.phmsa)]).filter(Boolean) as PhmsaMap[];
  if (!maps.length || !operatorIds.length) return {};
  const { db } = await cd<any>('db/knex.js');
  const out: Record<string, any> = {};
  const byDataset = new Map<string, any[]>();
  for (const m of maps) {
    if (!byDataset.has(m.dataset)) {
      const rows = m.dataset === 'gd_annual'
        ? await db('phmsa_reports').whereIn('phmsa_operator_id', operatorIds).select('report_year', 'data_json')
        : await db('annual_reports').where({ dataset: m.dataset, level: 'report' }).whereIn('phmsa_operator_id', operatorIds).select('report_year', 'data_json');
      byDataset.set(m.dataset, rows);
    }
    const rows = byDataset.get(m.dataset)!;
    const years = [...new Set(rows.map((r: any) => Number(r.report_year)))].sort((a, b) => b - a);
    const year = m.year === 'previous' ? years[1] : typeof m.year === 'number' ? m.year : years[0];
    const values = rows.filter((r: any) => Number(r.report_year) === year).map((r: any) => parse(r.data_json)?.[m.field]).filter((v: any) => v !== undefined && v !== null && v !== '');
    if (!values.length) continue;
    const nums = values.map((v: any) => Number(v));
    out[phmsaKey(m)] = nums.every((n: number) => Number.isFinite(n)) ? nums.reduce((a: number, b: number) => a + b, 0) : values[0];
    out[`${phmsaKey(m)}.year`] = year;
  }
  return out;
}

/** The PHMSA field list of a dataset (for the workflow editor's field picker and the AI guide). */
export async function phmsaFieldCatalogue(): Promise<{ dataset: string; label: string; fields: { name: string; label: string }[] }[]> {
  const fields = await cd<any>('phmsa/fields.js');
  const pd = await cd<any>('phmsa/pipelineData.js');
  const out: { dataset: string; label: string; fields: { name: string; label: string }[] }[] = [];
  try {
    const { db } = await cd<any>('db/knex.js');
    const gd = await db('phmsa_reports').orderBy('report_year', 'desc').first();
    const names = gd ? Object.keys(parse(gd.data_json)) : [];
    out.push({ dataset: 'gd_annual', label: 'Gas distribution annual reports (Form F 7100.1-1)', fields: names.map((n) => ({ name: n, label: fields.fieldLabel(n) })) });
    for (const ds of Object.keys(pd.DATASETS).filter((d: string) => d !== 'gd_annual' && pd.DATASETS[d].kind === 'annual')) {
      const r = await db('annual_reports').where({ dataset: ds, level: 'report' }).orderBy('report_year', 'desc').first();
      out.push({ dataset: ds, label: pd.DATASETS[ds].label, fields: r ? Object.keys(parse(r.data_json)).map((n) => ({ name: n, label: n })) : [] });
    }
  } catch (e) {
    console.error('[phmsa] field catalogue', e);
  }
  return out;
}
