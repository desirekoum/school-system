import { query } from '../../db/pool.js';
import { HttpError } from '../../middleware/errors.js';
import { isDate, today } from './engine.js';

/**
 * Reports read from posted entries only (drafts are not in the books yet).
 * Balance convention: balance = debit − credit (positive = debit balance, solde débiteur).
 */

export async function fiscalYear(id) {
  const { rows: [fy] } = id
    ? await query('SELECT * FROM accounting_fiscal_years WHERE id = $1', [id])
    : await query(`SELECT * FROM accounting_fiscal_years WHERE start_date <= $1 ORDER BY start_date DESC LIMIT 1`, [today()]);
  if (!fy) {
    const { rows: [any] } = await query('SELECT * FROM accounting_fiscal_years ORDER BY start_date DESC LIMIT 1');
    if (!any) throw new HttpError(404, 'No fiscal year yet: post a first entry or create the fiscal year');
    return any;
  }
  return fy;
}

/** Date range of a report: ?from&to inside the fiscal year, default the whole year */
export async function range(q) {
  const fy = await fiscalYear(q.fiscal_year_id);
  const from = q.from && isDate(q.from) ? q.from : fy.start_date;
  const to = q.to && isDate(q.to) ? q.to : fy.end_date;
  if (from > to) throw new HttpError(400, 'from must be before to');
  return { fy, from: String(from).slice(0, 10), to: String(to).slice(0, 10) };
}

/**
 * Balance générale (trial balance): per account, opening (carry-forward entries + movements before `from`),
 * movements of the period and closing balance. level = number of digits to group by (2, 3, 4) or 0 = as posted.
 */
export async function trialBalance(q) {
  const { fy, from, to } = await range(q);
  const level = [2, 3, 4].includes(Number(q.level)) ? Number(q.level) : 0;
  const code = level ? `substr(l.account_code, 1, ${level})` : 'l.account_code';
  const { rows } = await query(`
    SELECT ${code} AS code,
           COALESCE(SUM(l.debit) FILTER (WHERE e.journal_code = 'AN' OR e.entry_date < $2), 0)::float AS opening_debit,
           COALESCE(SUM(l.credit) FILTER (WHERE e.journal_code = 'AN' OR e.entry_date < $2), 0)::float AS opening_credit,
           COALESCE(SUM(l.debit) FILTER (WHERE e.journal_code <> 'AN' AND e.entry_date >= $2), 0)::float AS debit,
           COALESCE(SUM(l.credit) FILTER (WHERE e.journal_code <> 'AN' AND e.entry_date >= $2), 0)::float AS credit
    FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
    WHERE e.status = 'posted' AND e.fiscal_year_id = $1 AND e.entry_date <= $3
      ${q.class ? 'AND substr(l.account_code, 1, 1) = $4' : ''}
    GROUP BY 1 ORDER BY 1`, [fy.id, from, to, ...(q.class ? [String(q.class)] : [])]);
  const { rows: labels } = await query('SELECT code, label, label_en FROM accounting_accounts');
  const byCode = new Map(labels.map((a) => [a.code, a]));
  const out = rows.map((r) => {
    const opening = r.opening_debit - r.opening_credit;
    const closing = opening + r.debit - r.credit;
    return {
      ...r, label: byCode.get(r.code)?.label ?? '', label_en: byCode.get(r.code)?.label_en ?? '',
      class: Number(r.code[0]),
      closing_debit: closing > 0 ? closing : 0, closing_credit: closing < 0 ? -closing : 0,
    };
  });
  const sum = (k) => out.reduce((s, r) => s + r[k], 0);
  const totals = Object.fromEntries(['opening_debit', 'opening_credit', 'debit', 'credit', 'closing_debit', 'closing_credit'].map((k) => [k, sum(k)]));
  return { fiscal_year: fy, from, to, level, rows: out, totals, balanced: totals.debit === totals.credit && totals.closing_debit === totals.closing_credit };
}

/** Grand livre: the lines of an account (or every account starting with the prefix) with a running balance */
export async function generalLedger(q) {
  const { fy, from, to } = await range(q);
  const prefix = String(q.account ?? '').trim();
  if (!/^\d{1,12}$/.test(prefix)) throw new HttpError(400, 'account: give an account number or prefix (e.g. 5711 or 57)');
  const params = [fy.id, from, to, `${prefix}%`];
  const third = q.third_party_id ? ` AND l.third_party_id = $5` : '';
  if (q.third_party_id) params.push(q.third_party_id);
  const [{ rows: [open] }, { rows }] = await Promise.all([
    query(`SELECT COALESCE(SUM(l.debit), 0)::float AS debit, COALESCE(SUM(l.credit), 0)::float AS credit
           FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
           WHERE e.status = 'posted' AND e.fiscal_year_id = $1 AND (e.entry_date < $2 OR e.journal_code = 'AN') AND e.entry_date <= $3
             AND l.account_code LIKE $4${third}`, params),
    query(`SELECT l.id, l.account_code, a.label AS account_label, l.label AS line_label, l.debit, l.credit, l.due_date,
                  e.id AS entry_id, e.number, e.entry_date, e.journal_code, e.label, e.reference,
                  t.code AS third_party_code, t.name AS third_party_name
           FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
           JOIN accounting_accounts a ON a.code = l.account_code
           LEFT JOIN accounting_third_parties t ON t.id = l.third_party_id
           WHERE e.status = 'posted' AND e.fiscal_year_id = $1 AND e.entry_date >= $2 AND e.entry_date <= $3 AND e.journal_code <> 'AN'
             AND l.account_code LIKE $4${third}
           ORDER BY e.entry_date, e.posted_seq, l.line_no LIMIT 5001`, params),
  ]);
  let balance = open.debit - open.credit;
  const lines = rows.slice(0, 5000).map((r) => ({ ...r, balance: (balance += r.debit - r.credit) }));
  const { rows: [acc] } = await query('SELECT code, label, label_en FROM accounting_accounts WHERE code = $1', [prefix]);
  return {
    fiscal_year: fy, from, to, account: acc ?? { code: prefix }, opening: open.debit - open.credit,
    debit: lines.reduce((s, l) => s + l.debit, 0), credit: lines.reduce((s, l) => s + l.credit, 0),
    closing: balance, lines, truncated: rows.length > 5000,
  };
}

/** Balance auxiliaire: one row per student / supplier / employee sub-ledger account */
export async function thirdPartyBalances(q) {
  const kind = ['student', 'supplier', 'employee', 'other'].includes(q.kind) ? q.kind : 'student';
  const to = q.to && isDate(q.to) ? q.to : today();
  const { rows } = await query(`
    SELECT t.id, t.code, t.name, t.account_code, t.student_id, t.supplier_id, t.employee_id,
           COALESCE(SUM(l.debit), 0)::float AS debit, COALESCE(SUM(l.credit), 0)::float AS credit,
           COALESCE(SUM(l.debit - l.credit), 0)::float AS balance
    FROM accounting_third_parties t
    JOIN accounting_lines l ON l.third_party_id = t.id
    JOIN accounting_entries e ON e.id = l.entry_id AND e.status = 'posted' AND e.entry_date <= $2 AND ${NOT_CARRIED}
    WHERE t.kind = $1
    GROUP BY t.id ORDER BY t.name`, [kind, to]);
  const search = String(q.search ?? '').toLowerCase();
  const filtered = rows.filter((r) => (!search || `${r.code} ${r.name}`.toLowerCase().includes(search))
    && (q.nonzero !== 'true' || r.balance !== 0));
  return { kind, to, rows: filtered, totals: { debit: filtered.reduce((s, r) => s + r.debit, 0), credit: filtered.reduce((s, r) => s + r.credit, 0), balance: filtered.reduce((s, r) => s + r.balance, 0) } };
}

/**
 * Cumulative balance of the accounts starting with `prefix`, across fiscal years, up to `to`
 * (treasury, sub-ledgers). Carry-forward entries made by a closing restate earlier years: they are skipped,
 * while opening balances typed in by hand (first year in the app) count.
 */
export const NOT_CARRIED = "COALESCE(e.source_type, '') <> 'carry_forward'";
export async function balanceOf(prefix, to = today(), db = { query }) {
  const { rows: [r] } = await db.query(`
    SELECT COALESCE(SUM(l.debit - l.credit), 0)::float AS balance
    FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
    WHERE e.status = 'posted' AND e.entry_date <= $2 AND ${NOT_CARRIED} AND l.account_code LIKE $1`, [`${prefix}%`, to]);
  return r.balance;
}

/**
 * Balance of every account for a fiscal year, as at `to` (AN included): what the financial statements read.
 * Returns Map(code → balance) at full account detail.
 */
export async function yearBalances(fyId, to) {
  const { rows } = await query(`
    SELECT l.account_code AS code, SUM(l.debit - l.credit)::float AS balance
    FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
    WHERE e.status = 'posted' AND e.fiscal_year_id = $1 AND e.entry_date <= $2
    GROUP BY l.account_code`, [fyId, to]);
  return new Map(rows.map((r) => [r.code, r.balance]));
}

/** Journal listing (brouillard / journal): entries of a journal and period, with totals */
export const ENTRIES = {
  baseSql: `
    SELECT e.id, e.journal_code, e.number, e.entry_date, e.label, e.reference, e.status, e.total, e.source_type, e.source_id,
           e.reversal_of, e.reversed_by, e.created_by, e.posted_by, e.posted_at, e.fiscal_year_id,
           (SELECT string_agg(l.account_code, ' ' ORDER BY l.line_no) FROM accounting_lines l WHERE l.entry_id = e.id) AS accounts
    FROM accounting_entries e`,
  orderBy: 'entry_date DESC, id DESC',
  searchColumns: ['number', 'label', 'reference', 'accounts'],
  filters: ['journal_code', 'status', 'source_type', 'fiscal_year_id'],
};
