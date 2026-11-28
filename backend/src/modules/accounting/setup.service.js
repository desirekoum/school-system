import { query } from '../../db/pool.js';
import { CHART, JOURNALS, TREASURY, DEFAULT_SETTINGS } from './chart.js';
import { invalidateSettings } from './engine.js';

/**
 * First start with the module on: seeds the SYSCOHADA chart, the journals, the treasury accounts and the
 * settings. Idempotent (ON CONFLICT DO NOTHING): accounts the school edited or added are kept.
 */
export async function ensureSetup() {
  const { rows: [{ n }] } = await query('SELECT count(*)::int AS n FROM accounting_accounts');
  for (const [code, label, labelEn, third] of CHART) {
    await query(`INSERT INTO accounting_accounts (code, label, label_en, class, third_party_kind)
                 VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`, [code, label, labelEn, Number(code[0]), third ?? null]);
  }
  for (const [code, label, labelEn, kind] of JOURNALS) {
    await query('INSERT INTO accounting_journals (code, label, label_en, kind) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [code, label, labelEn, kind]);
  }
  for (const [kind, name, account, journal, operator] of TREASURY) {
    await query(`INSERT INTO accounting_treasury_accounts (kind, name, account_code, journal_code, operator)
                 VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`, [kind, name, account, journal, operator]);
  }
  for (const [name, value] of Object.entries(DEFAULT_SETTINGS)) {
    await query('INSERT INTO accounting_settings (name, value) VALUES ($1, $2) ON CONFLICT DO NOTHING', [name, value]);
  }
  invalidateSettings();
  return { seeded: n === 0 };
}

/** Are the accounting tables there? (module switched on but `npm run migrate` not run yet) */
export async function tablesReady() {
  try {
    await query('SELECT 1 FROM accounting_state WHERE id = 1');
    return true;
  } catch {
    return false;
  }
}
