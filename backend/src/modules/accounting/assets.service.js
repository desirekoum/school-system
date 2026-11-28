import { query } from '../../db/pool.js';
import { HttpError } from '../../middleware/errors.js';
import { audit, createEntry, docNumber, getSettings, int, isDate, today, tx } from './engine.js';
import { resolveTreasury } from './treasury.service.js';
import { depreciationAccountOf, depreciationExpenseOf } from './chart.js';

/**
 * Fixed assets (immobilisations, class 2) and their depreciation (amortissements, 28x / 681x).
 * Linear: (cost − residual) / life, prorata temporis on a 360-day year (30-day months) from the in-service date.
 * Declining (dégressif): linear rate × 1.5 (3–4 years), 2 (5–6) or 2.5 (> 6), first year prorated by months,
 * switching to linear on the remaining life as soon as that gives more.
 * The yearly run is idempotent: one row per asset and fiscal year (accounting_depreciations), one OD entry per run.
 * Disposal (cession): complementary depreciation, then D 28x + D 812 net book value / C 2x cost, and D treasury or 485 / C 822 price.
 */

// ---------- Schedule ----------

const ymd = (d) => d.split('-').map(Number);
/** Days between two dates included, 30/360 convention */
function days360(from, to) {
  const [y1, m1, d1] = ymd(from);
  const [y2, m2, d2] = ymd(to);
  return (y2 - y1) * 360 + (m2 - m1) * 30 + (Math.min(d2, 30) - Math.min(d1, 30)) + 1;
}
const coefficient = (life) => (life <= 2 ? 1 : life <= 4 ? 1.5 : life <= 6 ? 2 : 2.5);

/** Declining schedule: amount per calendar year (Map year → amount) */
function decliningYears(a) {
  const base = a.cost - a.residual_value;
  const rate = coefficient(a.useful_life) / a.useful_life;
  const [y0, m0] = ymd(a.in_service_date);
  const out = new Map();
  let nbv = base;
  let remaining = a.useful_life;              // years of life left at the start of the year
  for (let y = y0; nbv > 0.5 && y < y0 + a.useful_life + 2; y += 1) {
    const share = y === y0 ? (13 - m0) / 12 : 1;
    const declining = nbv * rate * share;
    const linear = remaining > 0 ? (nbv / remaining) * share : nbv;
    const amount = Math.min(nbv, Math.max(declining, linear));
    out.set(y, amount);
    nbv -= amount;
    remaining -= share;
  }
  return out;
}

/** Accumulated depreciation of the asset at `date` (theoretical, from the in-service date), in FCFA */
export function accumulatedAt(a, date) {
  if (date < a.in_service_date) return 0;
  const base = a.cost - a.residual_value;
  if (a.method === 'declining') {
    const years = decliningYears(a);
    const [y, m] = ymd(date);
    let sum = 0;
    for (const [year, amount] of years) {
      if (year < y) sum += amount;
      else if (year === y) {
        const first = year === ymd(a.in_service_date)[0] ? ymd(a.in_service_date)[1] : 1;
        sum += amount * Math.min(1, (m - first + 1) / (13 - first));
      }
    }
    return Math.round(Math.min(base, sum));
  }
  return Math.round(Math.min(base, (base * days360(a.in_service_date, date)) / (360 * a.useful_life)));
}

/** Depreciation to book over [from, to]: what the schedule accrues there, beyond what was depreciated before the books started */
const dueFor = (a, from, to) => {
  const end = a.disposed_at && a.disposed_at < to ? a.disposed_at : to;
  if (end < from) return 0;
  const before = Math.max(a.prior_depreciation, accumulatedAt(a, prevDay(from)));
  return Math.max(0, accumulatedAt(a, end) - before);
};
const prevDay = (d) => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Yearly plan (tableau d'amortissement) by calendar year */
export function schedule(a) {
  const rows = [];
  const base = a.cost - a.residual_value;
  let acc = a.prior_depreciation;
  for (let y = ymd(a.in_service_date)[0]; acc < base && rows.length < 101; y += 1) {
    const amount = dueFor(a, `${y}-01-01`, `${y}-12-31`);
    const opening = a.cost - acc;
    acc += amount;
    if (amount || rows.length) rows.push({ year: y, opening, amount, accumulated: acc, closing: a.cost - acc });
    if (a.disposed_at && a.disposed_at <= `${y}-12-31`) break;
  }
  return rows;
}

// ---------- Register ----------

const DEPRECIATED = '(a.prior_depreciation + COALESCE((SELECT SUM(d.amount) FROM accounting_depreciations d WHERE d.asset_id = a.id), 0))';
const WITH_TOTALS = `
  SELECT a.*, ${DEPRECIATED}::int AS depreciated, (a.cost - ${DEPRECIATED})::int AS net_value,
         acc.label AS account_label, acc.label_en AS account_label_en
  FROM accounting_assets a JOIN accounting_accounts acc ON acc.code = a.account_code`;

export const ASSETS = {
  baseSql: `SELECT * FROM (${WITH_TOTALS}) x`,
  orderBy: 'acquisition_date DESC, id DESC',
  searchColumns: ['code', 'label', 'location', 'supplier', 'account_code'],
  filters: ['status', 'account_code', 'method'],
};

export async function getAsset(id, db = { query }) {
  const { rows: [a] } = await db.query(`${WITH_TOTALS} WHERE a.id = $1`, [id]);
  if (!a) throw new HttpError(404, 'Asset not found');
  const { rows: booked } = await db.query(`SELECT d.*, f.code AS fiscal_year, e.number AS entry_number FROM accounting_depreciations d
                                           JOIN accounting_fiscal_years f ON f.id = d.fiscal_year_id LEFT JOIN accounting_entries e ON e.id = d.entry_id
                                           WHERE d.asset_id = $1 ORDER BY f.start_date`, [id]);
  return { ...a, schedule: schedule(a), booked };
}

async function accountExists(db, code) {
  return (await db.query('SELECT 1 FROM accounting_accounts WHERE code = $1 AND is_active = true', [code])).rowCount > 0;
}
async function firstExisting(db, codes) {
  for (const c of codes) if (c && (await accountExists(db, c))) return c;
  return null;
}

/**
 * Registers an asset. Its purchase is either already in the books (`source_line_id`: a class-2 debit line, see candidates,
 * or nothing for an opening balance) or booked now with `record_acquisition` = { method, treasury_account, reference }.
 */
export async function createAsset(b, who) {
  if (!b.label?.trim()) throw new HttpError(400, 'Missing: label');
  const account = String(b.account_code ?? '');
  if (!/^2[1-7]/.test(account)) throw new HttpError(400, 'account_code must be a fixed-asset account (21 to 27)');
  if (!isDate(b.acquisition_date)) throw new HttpError(400, 'acquisition_date must be YYYY-MM-DD');
  const inService = b.in_service_date || b.acquisition_date;
  if (!isDate(inService) || inService < b.acquisition_date) throw new HttpError(400, 'in_service_date cannot be before acquisition_date');
  const cost = int(b.cost);
  const residual = Math.max(0, int(b.residual_value));
  const life = int(b.useful_life);
  const prior = Math.max(0, int(b.prior_depreciation));
  if (!(cost > 0) || residual >= cost) throw new HttpError(400, 'cost must be positive and above the residual value');
  if (!(life >= 1 && life <= 100)) throw new HttpError(400, 'useful_life is a number of years (1 to 100)');
  if (prior > cost - residual) throw new HttpError(400, 'prior_depreciation cannot exceed the depreciable amount');
  const method = b.method === 'declining' ? 'declining' : 'linear';
  const id = await tx(async (c) => {
    if (!(await accountExists(c, account))) throw new HttpError(400, `Unknown account ${account}`);
    // Land (22) is not depreciated: the accounts are still required, a 0 schedule follows from life = 100 by convention
    const dep = b.depreciation_account || await firstExisting(c, [depreciationAccountOf(account), `28${account.slice(1, 2)}`]);
    const exp = b.expense_account || depreciationExpenseOf(account);
    if (!dep || !(await accountExists(c, dep))) throw new HttpError(400, `No depreciation account for ${account}: create it in the chart (28…)`);
    if (!(await accountExists(c, exp))) throw new HttpError(400, `Unknown account ${exp}`);
    if (b.source_line_id) {
      const { rows: [l] } = await c.query(`SELECT l.* FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
                                           WHERE l.id = $1 AND e.status = 'posted' AND l.debit > 0 AND l.account_code LIKE '2%'`, [b.source_line_id]);
      if (!l) throw new HttpError(400, 'source_line_id must be a posted debit line of a class-2 account');
    }
    const code = b.code?.trim() || await docNumber(c, 'IMM', b.acquisition_date);
    const { rows: [a] } = await c.query(`
      INSERT INTO accounting_assets (code, label, account_code, depreciation_account, expense_account, acquisition_date, in_service_date, cost,
        residual_value, useful_life, method, location, supplier, source_line_id, prior_depreciation)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
    [code, b.label.trim(), account, dep, exp, b.acquisition_date, inService, cost, residual, life, method, b.location || null, b.supplier || null,
      b.source_line_id || null, prior]);
    if (b.record_acquisition && !b.source_line_id) {
      const ra = b.record_acquisition;
      const t = await resolveTreasury(c, { account: ra.treasury_account, method: ra.method || 'bank_transfer' });
      const entryId = await createEntry(c, { journal: t.journal_code, date: b.acquisition_date, label: `Acquisition ${b.label.trim()}`, reference: ra.reference || code,
        lines: [{ account, debit: cost }, { account: t.account_code, credit: cost }], source: { type: 'asset', id: a.id, amount: cost }, user: who });
      await c.query('UPDATE accounting_assets SET acquisition_entry_id = $2 WHERE id = $1', [a.id, entryId]);
    }
    await audit(c, who, 'asset.create', 'asset', a.id, { code, cost });
    return a.id;
  });
  return getAsset(id);
}

/** Description fields only: amounts and dates are frozen once a depreciation was booked */
export async function updateAsset(id, b, who) {
  const a = await getAsset(id);
  const frozen = a.booked.length > 0 || a.status === 'disposed';
  const fields = { label: b.label ?? a.label, location: b.location ?? a.location, supplier: b.supplier ?? a.supplier };
  if (!frozen) {
    if (b.useful_life !== undefined) fields.useful_life = int(b.useful_life);
    if (b.residual_value !== undefined) fields.residual_value = Math.max(0, int(b.residual_value));
    if (b.method) fields.method = b.method === 'declining' ? 'declining' : 'linear';
    if (b.in_service_date) fields.in_service_date = b.in_service_date;
  } else if (['useful_life', 'residual_value', 'method', 'in_service_date', 'cost'].some((k) => b[k] !== undefined && b[k] !== a[k])) {
    throw new HttpError(409, 'Depreciation was already booked: the plan of this asset can no longer change');
  }
  const keys = Object.keys(fields);
  await query(`UPDATE accounting_assets SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => fields[k])]);
  await audit({ query }, who, 'asset.update', 'asset', Number(id), fields);
  return getAsset(id);
}

export async function deleteAsset(id, who) {
  const a = await getAsset(id);
  if (a.booked.length || a.acquisition_entry_id || a.status === 'disposed') throw new HttpError(409, 'This asset has entries: dispose of it instead');
  await query('DELETE FROM accounting_assets WHERE id = $1', [id]);
  await audit({ query }, who, 'asset.delete', 'asset', Number(id), { code: a.code });
}

/** Class-2 purchases in the books that have no asset record yet (to register them in one click) */
export async function candidates() {
  const { rows } = await query(`
    SELECT l.id AS line_id, l.account_code, l.debit AS amount, l.label AS line_label, e.entry_date, e.number, e.label, a.label AS account_label
    FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id JOIN accounting_accounts a ON a.code = l.account_code
    WHERE e.status = 'posted' AND l.debit > 0 AND l.account_code LIKE '2%' AND substr(l.account_code, 1, 2) NOT IN ('28', '29')
      AND e.journal_code <> 'AN' AND e.reversed_by IS NULL AND e.reversal_of IS NULL
      AND NOT EXISTS (SELECT 1 FROM accounting_assets x WHERE x.source_line_id = l.id OR x.acquisition_entry_id = e.id)
    ORDER BY e.entry_date DESC LIMIT 200`);
  return rows;
}

// ---------- Depreciation run ----------

/** What the run of a fiscal year would book (preview), or books it (`post`) */
export async function depreciationRun(fiscalYearId, { post = false } = {}, who) {
  const work = async (c) => {
    const { rows: [fy] } = await c.query('SELECT * FROM accounting_fiscal_years WHERE id = $1', [fiscalYearId]);
    if (!fy) throw new HttpError(404, 'Fiscal year not found');
    if (post && fy.status === 'closed') throw new HttpError(409, 'This fiscal year is closed');
    // Booked at year end, once the year is over (a disposal during the year books its own prorata)
    if (post && today() < fy.end_date) throw new HttpError(409, `Depreciation of ${fy.code} is booked at year end: from ${fy.end_date}`);
    const { rows: assets } = await c.query(`
      SELECT a.* FROM accounting_assets a WHERE a.in_service_date <= $2 AND (a.disposed_at IS NULL OR a.disposed_at >= $1)
        AND NOT EXISTS (SELECT 1 FROM accounting_depreciations d WHERE d.asset_id = a.id AND d.fiscal_year_id = $3) ORDER BY a.code`,
    [fy.start_date, fy.end_date, fy.id]);
    const items = assets.map((a) => ({ asset_id: a.id, code: a.code, label: a.label, debit: a.expense_account, credit: a.depreciation_account,
      amount: dueFor(a, fy.start_date, fy.end_date) })).filter((i) => i.amount > 0);
    const total = items.reduce((s, i) => s + i.amount, 0);
    if (!post) return { fiscal_year: fy, items, total };
    if (!items.length) throw new HttpError(409, 'Nothing to depreciate for this fiscal year');
    const sums = new Map();
    for (const i of items) {
      sums.set(`D${i.debit}`, (sums.get(`D${i.debit}`) ?? 0) + i.amount);
      sums.set(`C${i.credit}`, (sums.get(`C${i.credit}`) ?? 0) + i.amount);
    }
    const lines = [...sums].map(([k, amount]) => (k[0] === 'D' ? { account: k.slice(1), debit: amount } : { account: k.slice(1), credit: amount }));
    const entryId = await createEntry(c, { journal: 'OD', date: fy.end_date, label: `Dotations aux amortissements ${fy.code}`, reference: `AMORT-${fy.code}`,
      lines, source: { type: 'depreciation', id: fy.id, amount: total }, user: who, strict: true });
    for (const i of items) {
      await c.query('INSERT INTO accounting_depreciations (asset_id, fiscal_year_id, amount, entry_id) VALUES ($1, $2, $3, $4)', [i.asset_id, fy.id, i.amount, entryId]);
    }
    await audit(c, who, 'asset.depreciate', 'fiscal_year', fy.id, { total, assets: items.length, entry_id: entryId });
    return { fiscal_year: fy, items, total, entry_id: entryId };
  };
  return post ? tx(work) : work({ query });
}

// ---------- Disposal ----------

/** Sale or scrapping: price 0 = mise au rebut. `method` books the cash received; without it, the price goes to 485 (to be collected) */
export async function disposeAsset(id, { date = today(), price = 0, method, treasury_account, reference }, who) {
  if (!isDate(date) || date > today()) throw new HttpError(400, 'date must be a date, not in the future');
  const proceeds = Math.max(0, int(price));
  await tx(async (c) => {
    const s = await getSettings(c);
    const { rows: [a] } = await c.query('SELECT * FROM accounting_assets WHERE id = $1 FOR UPDATE', [id]);
    if (!a) throw new HttpError(404, 'Asset not found');
    if (a.status === 'disposed') throw new HttpError(409, 'Already disposed of');
    if (date < a.acquisition_date) throw new HttpError(400, 'The disposal cannot be before the acquisition');
    const { rows: [fy] } = await c.query('SELECT * FROM accounting_fiscal_years WHERE start_date <= $1 AND end_date >= $1', [date]);
    const disposed = { ...a, disposed_at: date };
    // Complementary depreciation of the disposal year (prorata up to the disposal date)
    if (fy) {
      const { rowCount: done } = await c.query('SELECT 1 FROM accounting_depreciations WHERE asset_id = $1 AND fiscal_year_id = $2', [a.id, fy.id]);
      const amount = done ? 0 : dueFor(disposed, fy.start_date, date);
      if (amount > 0) {
        const entryId = await createEntry(c, { journal: 'OD', date, label: `Amortissement complémentaire ${a.code} (cession)`, reference: a.code,
          lines: [{ account: a.expense_account, debit: amount }, { account: a.depreciation_account, credit: amount }],
          source: { type: 'depreciation', id: fy.id, amount }, user: who, strict: true });
        await c.query('INSERT INTO accounting_depreciations (asset_id, fiscal_year_id, amount, entry_id) VALUES ($1, $2, $3, $4)', [a.id, fy.id, amount, entryId]);
      }
    }
    const { rows: [d] } = await c.query('SELECT COALESCE(SUM(amount), 0)::int AS total FROM accounting_depreciations WHERE asset_id = $1', [a.id]);
    const depreciated = a.prior_depreciation + d.total;
    const nbv = a.cost - depreciated;
    const lines = [
      { account: a.depreciation_account, debit: depreciated },
      { account: s['account.disposal_value'], debit: nbv },
      { account: a.account_code, credit: a.cost },
    ];
    if (proceeds) {
      const t = method ? await resolveTreasury(c, { account: treasury_account, method }) : null;
      lines.push({ account: t?.account_code ?? s['account.disposal_receivable'], debit: proceeds }, { account: s['account.disposal_proceeds'], credit: proceeds });
    }
    const entryId = await createEntry(c, { journal: 'OD', date, label: `Cession ${a.code} — ${a.label}`, reference: reference || a.code,
      lines, source: { type: 'asset_disposal', id: a.id, amount: proceeds }, user: who, strict: true });
    await c.query(`UPDATE accounting_assets SET status = 'disposed', disposed_at = $2, disposal_price = $3, disposal_entry_id = $4 WHERE id = $1`,
      [a.id, date, proceeds, entryId]);
    await audit(c, who, 'asset.dispose', 'asset', a.id, { price: proceeds, net_value: nbv, gain: proceeds - nbv });
  });
  return getAsset(id);
}
