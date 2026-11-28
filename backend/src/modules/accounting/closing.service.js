import { query } from '../../db/pool.js';
import { HttpError } from '../../middleware/errors.js';
import { audit, createEntry, isDate, lockBooks, today, tx } from './engine.js';
import { syncStatus } from './sync.service.js';
import { getSettings } from './engine.js';

/**
 * Period locking and year-end closing.
 * - Locking a month refuses new entries dated in it (the VAT return, the payroll… of that month are final).
 * - Closing a fiscal year: every month is locked, the result is computed (classes 6, 7, 8), and the balances of the
 *   balance-sheet accounts (classes 1 to 5) are carried forward into the next year as one "à-nouveaux" entry (AN)
 *   dated its first day, with the result in 131 (profit) or 139 (loss) until the owners appropriate it.
 * A closed year can never be reopened (intangibility): late corrections go into the open year.
 */

const months = (from, to) => {
  const out = [];
  for (let d = new Date(`${String(from).slice(0, 7)}-01T00:00:00Z`); d.toISOString().slice(0, 10) <= String(to).slice(0, 10); d.setUTCMonth(d.getUTCMonth() + 1)) {
    out.push(d.toISOString().slice(0, 7));
  }
  return out;
};

export async function listFiscalYears() {
  const [{ rows: years }, { rows: locks }] = await Promise.all([
    query(`SELECT fy.*, (SELECT count(*)::int FROM accounting_entries e WHERE e.fiscal_year_id = fy.id AND e.status = 'posted') AS posted,
                  (SELECT count(*)::int FROM accounting_entries e WHERE e.fiscal_year_id = fy.id AND e.status = 'draft') AS drafts
           FROM accounting_fiscal_years fy ORDER BY fy.start_date DESC`),
    query('SELECT * FROM accounting_period_locks ORDER BY period'),
  ]);
  const locked = new Map(locks.map((l) => [l.period, l]));
  return years.map((fy) => ({
    ...fy,
    periods: months(fy.start_date, fy.end_date).map((p) => ({ period: p, locked: locked.has(p), locked_at: locked.get(p)?.locked_at ?? null, locked_by: locked.get(p)?.locked_by ?? null })),
  }));
}

export async function createFiscalYear({ code, start_date, end_date }, who) {
  if (!code?.trim() || !isDate(start_date) || !isDate(end_date)) throw new HttpError(400, 'code, start_date and end_date (YYYY-MM-DD) are required');
  if (end_date <= start_date) throw new HttpError(400, 'end_date must be after start_date');
  const { rowCount } = await query('SELECT 1 FROM accounting_fiscal_years WHERE start_date <= $2 AND end_date >= $1', [start_date, end_date]);
  if (rowCount) throw new HttpError(409, 'This period overlaps another fiscal year');
  const { rows: [fy] } = await query('INSERT INTO accounting_fiscal_years (code, start_date, end_date) VALUES ($1, $2, $3) RETURNING *', [code.trim(), start_date, end_date]);
  await audit({ query }, who, 'fiscal_year.create', 'fiscal_year', fy.id, { code, start_date, end_date });
  return fy;
}

export async function lockPeriod(period, who, lock = true) {
  if (!/^\d{4}-\d{2}$/.test(period)) throw new HttpError(400, 'period must be YYYY-MM');
  return tx(async (c) => {
    await lockBooks(c);
    const { rows: [fy] } = await c.query('SELECT * FROM accounting_fiscal_years WHERE start_date <= $1 AND end_date >= $1', [`${period}-01`]);
    if (fy?.status === 'closed') throw new HttpError(409, 'This month belongs to a closed fiscal year: it stays locked');
    if (lock) {
      const { rows: [d] } = await c.query(`SELECT count(*)::int AS n FROM accounting_entries WHERE status = 'draft' AND entry_date >= $1 AND entry_date <= $2`,
        [`${period}-01`, `${period}-31`]);
      if (d.n) throw new HttpError(409, `${d.n} draft entries are dated in ${period}: post or delete them first`);
      await c.query('INSERT INTO accounting_period_locks (period, locked_by) VALUES ($1, $2) ON CONFLICT DO NOTHING', [period, who.name]);
    } else {
      await c.query('DELETE FROM accounting_period_locks WHERE period = $1', [period]);
    }
    await audit(c, who, lock ? 'period.lock' : 'period.unlock', 'period', null, { period });
    return { period, locked: lock };
  });
}

/** Everything that must be true before a year is closed, and the figures of the closing */
export async function closingCheck(fyId) {
  const { rows: [fy] } = await query('SELECT * FROM accounting_fiscal_years WHERE id = $1', [fyId]);
  if (!fy) throw new HttpError(404, 'Fiscal year not found');
  const [{ rows: [d] }, { rows: [earlier] }, { rows: [tb] }, { rows: [res] }, sync, s] = await Promise.all([
    query(`SELECT count(*)::int AS n FROM accounting_entries WHERE fiscal_year_id = $1 AND status = 'draft'`, [fyId]),
    query(`SELECT count(*)::int AS n FROM accounting_fiscal_years WHERE start_date < $1 AND status = 'open'`, [fy.start_date]),
    query(`SELECT COALESCE(SUM(l.debit), 0)::float AS debit, COALESCE(SUM(l.credit), 0)::float AS credit
           FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id WHERE e.fiscal_year_id = $1 AND e.status = 'posted'`, [fyId]),
    query(`SELECT COALESCE(SUM(l.credit - l.debit), 0)::float AS result
           FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
           WHERE e.fiscal_year_id = $1 AND e.status = 'posted' AND substr(l.account_code, 1, 1) IN ('6', '7', '8')`, [fyId]),
    syncStatus(),
    getSettings(),
  ]);
  const { rows: [deferred] } = await query(`SELECT count(*)::int AS n FROM accounting_entries WHERE source_type = 'deferred_income' AND source_id = $1`, [fyId]);
  const checks = [
    { key: 'drafts', ok: d.n === 0, count: d.n },
    { key: 'earlier_open', ok: earlier.n === 0, count: earlier.n },
    { key: 'balanced', ok: tb.debit === tb.credit, debit: tb.debit, credit: tb.credit },
    { key: 'sync', ok: sync.total === 0, count: sync.total },
    { key: 'ended', ok: String(fy.end_date).slice(0, 10) < today(), end_date: fy.end_date },
  ];
  return {
    fiscal_year: fy, result: res.result, checks, can_close: fy.status === 'open' && checks.every((c) => c.ok || c.key === 'ended'),
    deferred_income: { posted: deferred.n > 0, suggestion: await deferredSuggestion(fy, s) },
  };
}

/**
 * Produits constatés d'avance: tuition billed for a school year that runs past the closing date belongs partly
 * to the next fiscal year. Suggestion = tuition billed in the year × months after the closing / months of the school year.
 */
async function deferredSuggestion(fy, s) {
  const end = String(fy.end_date).slice(0, 10);
  const { rows: years } = await query('SELECT name, start_date, end_date FROM academic_years WHERE start_date <= $1 AND end_date > $1', [end]);
  let total = 0;
  for (const y of years) {
    const { rows: [b] } = await query(`
      SELECT COALESCE(SUM(l.credit - l.debit), 0)::float AS billed
      FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
      JOIN registrations r ON r.id = e.source_id AND e.source_type = 'registration'
      WHERE e.fiscal_year_id = $1 AND e.status = 'posted' AND r.academic_year = $2 AND l.account_code = $3`, [fy.id, y.name, s['account.tuition']]);
    const span = months(y.start_date, y.end_date).length;
    const after = months(end, y.end_date).length - 1;
    total += Math.round((b.billed * after) / span);
  }
  return total;
}

/** Posts the deferral at year end (D 706110 / C 477) and its reversal on the first day of the next year */
export async function postDeferredIncome(fyId, amount, who) {
  amount = Math.round(Number(amount));
  if (!(amount > 0)) throw new HttpError(400, 'amount must be a positive number of FCFA');
  return tx(async (c) => {
    const { rows: [fy] } = await c.query('SELECT * FROM accounting_fiscal_years WHERE id = $1', [fyId]);
    if (!fy || fy.status !== 'open') throw new HttpError(409, 'Only an open fiscal year can receive the deferral');
    const s = await getSettings(c);
    const end = String(fy.end_date).slice(0, 10);
    const lines = [{ account: s['account.tuition'], debit: amount }, { account: s['account.deferred_income'], credit: amount }];
    const id = await createEntry(c, { journal: 'OD', date: end, label: `Produits constatés d'avance — scolarité (exercice ${fy.code})`, lines, source: { type: 'deferred_income', id: fy.id }, user: who, strict: true });
    const next = new Date(`${end}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + 1);
    await createEntry(c, { journal: 'OD', date: next.toISOString().slice(0, 10), label: `Extourne des produits constatés d'avance de ${fy.code}`,
      lines: lines.map((l) => ({ account: l.account, debit: l.credit, credit: l.debit })), source: { type: 'deferred_income_reversal', id: fy.id }, user: who });
    await audit(c, who, 'fiscal_year.deferred_income', 'fiscal_year', fy.id, { amount });
    return { entry_id: id };
  });
}

export async function closeFiscalYear(fyId, who) {
  const check = await closingCheck(fyId);
  if (check.fiscal_year.status === 'closed') throw new HttpError(409, 'This fiscal year is already closed');
  const failed = check.checks.filter((c) => !c.ok && c.key !== 'ended');
  if (failed.length) throw new HttpError(409, `Cannot close yet: ${failed.map((f) => f.key).join(', ')}`);
  return tx(async (c) => {
    await lockBooks(c);
    const fy = check.fiscal_year;
    const s = await getSettings(c);
    // Balances of the balance-sheet accounts (with their sub-ledger detail) at the end of the year
    const { rows: balances } = await c.query(`
      SELECT l.account_code, l.third_party_id, SUM(l.debit - l.credit)::float AS balance
      FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
      WHERE e.fiscal_year_id = $1 AND e.status = 'posted' AND substr(l.account_code, 1, 1) IN ('1', '2', '3', '4', '5')
      GROUP BY l.account_code, l.third_party_id HAVING SUM(l.debit - l.credit) <> 0`, [fy.id]);
    const { rows: [r] } = await c.query(`
      SELECT COALESCE(SUM(l.credit - l.debit), 0)::float AS result FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
      WHERE e.fiscal_year_id = $1 AND e.status = 'posted' AND substr(l.account_code, 1, 1) IN ('6', '7', '8')`, [fy.id]);

    // Next fiscal year (same length, starting the day after)
    const end = String(fy.end_date).slice(0, 10);
    const start = new Date(`${end}T00:00:00Z`); start.setUTCDate(start.getUTCDate() + 1);
    const nextStart = start.toISOString().slice(0, 10);
    let { rows: [next] } = await c.query('SELECT * FROM accounting_fiscal_years WHERE start_date = $1', [nextStart]);
    if (!next) {
      const nextEnd = new Date(start); nextEnd.setUTCFullYear(nextEnd.getUTCFullYear() + 1); nextEnd.setUTCDate(nextEnd.getUTCDate() - 1);
      const code = nextStart.slice(0, 4) === nextEnd.toISOString().slice(0, 4) ? nextStart.slice(0, 4) : `${nextStart.slice(0, 4)}-${nextEnd.toISOString().slice(2, 4)}`;
      ({ rows: [next] } = await c.query('INSERT INTO accounting_fiscal_years (code, start_date, end_date) VALUES ($1, $2, $3) RETURNING *', [code, nextStart, nextEnd.toISOString().slice(0, 10)]));
    }

    for (const p of months(fy.start_date, fy.end_date)) {
      await c.query('INSERT INTO accounting_period_locks (period, locked_by) VALUES ($1, $2) ON CONFLICT DO NOTHING', [p, who.name]);
    }
    await c.query(`UPDATE accounting_fiscal_years SET status = 'closed', result = $2, closed_at = now(), closed_by = $3 WHERE id = $1`, [fy.id, Math.round(r.result), who.name]);

    let anId = null;
    if (balances.length || r.result) {
      const lines = balances.map((b) => ({ account: b.account_code, third_party_id: b.third_party_id, debit: b.balance > 0 ? b.balance : 0, credit: b.balance < 0 ? -b.balance : 0 }));
      if (r.result > 0) lines.push({ account: s['account.profit'], credit: r.result, label: `Résultat ${fy.code}` });
      if (r.result < 0) lines.push({ account: s['account.loss'], debit: -r.result, label: `Résultat ${fy.code}` });
      anId = await createEntry(c, { journal: 'AN', date: nextStart, label: `À-nouveaux de l'exercice ${fy.code}`, lines, source: { type: 'carry_forward', id: fy.id }, user: who, strict: true });
    }
    await audit(c, who, 'fiscal_year.close', 'fiscal_year', fy.id, { result: r.result, carry_forward_entry: anId, next: next.code });
    return { closed: fy.code, result: r.result, next_fiscal_year: next, carry_forward_entry_id: anId };
  });
}
