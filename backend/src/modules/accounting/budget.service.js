import { query } from '../../db/pool.js';
import { HttpError } from '../../middleware/errors.js';
import { audit, int, isDate, today, tx } from './engine.js';

/**
 * Budget per school year (or fiscal year): an amount per account or group of accounts ('6052' electricity,
 * '66' all staff costs, '706110' tuition). Actual = what the posted entries show over the budget's dates:
 * expenses and investments (classes 2, 6) on the debit side, income (class 7) on the credit side.
 */

const sign = (prefix) => (prefix.startsWith('7') ? -1 : 1);

async function actuals(budget, lines, db = { query }) {
  const out = new Map();
  for (const l of lines) {
    const { rows: [r] } = await db.query(`
      SELECT COALESCE(SUM(x.debit - x.credit), 0)::float AS amount
      FROM accounting_lines x JOIN accounting_entries e ON e.id = x.entry_id
      WHERE e.status = 'posted' AND e.journal_code <> 'AN' AND e.entry_date >= $1 AND e.entry_date <= $2 AND x.account_code LIKE $3`,
    [budget.start_date, budget.end_date, `${l.account_prefix}%`]);
    out.set(l.account_prefix, sign(l.account_prefix) * r.amount);
  }
  return out;
}

const status = (actual, amount, pct, prefix) => {
  if (prefix.startsWith('7')) return actual >= amount ? 'ok' : 'below';
  if (!amount) return actual > 0 ? 'over' : 'ok';
  if (actual > amount) return 'over';
  return actual >= (amount * pct) / 100 ? 'warning' : 'ok';
};

export async function listBudgets() {
  return (await query(`SELECT b.*, (SELECT COALESCE(SUM(amount), 0)::float FROM accounting_budget_lines l WHERE l.budget_id = b.id AND substr(l.account_prefix, 1, 1) <> '7') AS expenses,
                              (SELECT COALESCE(SUM(amount), 0)::float FROM accounting_budget_lines l WHERE l.budget_id = b.id AND substr(l.account_prefix, 1, 1) = '7') AS income
                       FROM accounting_budgets b ORDER BY b.start_date DESC`)).rows;
}

/** Budget vs actual, line by line, with the share of the period elapsed (to read the consumption rate) */
export async function budgetReport(id) {
  const { rows: [b] } = await query('SELECT * FROM accounting_budgets WHERE id = $1', [id]);
  if (!b) throw new HttpError(404, 'Budget not found');
  const { rows: lines } = await query(`SELECT l.*, a.label AS account_label, a.label_en AS account_label_en FROM accounting_budget_lines l
                                       LEFT JOIN accounting_accounts a ON a.code = l.account_prefix WHERE l.budget_id = $1 ORDER BY l.account_prefix`, [id]);
  const act = await actuals(b, lines);
  const rows = lines.map((l) => {
    const actual = act.get(l.account_prefix) ?? 0;
    return { ...l, actual, remaining: l.amount - actual, pct: l.amount ? Math.round((actual / l.amount) * 1000) / 10 : null, status: status(actual, l.amount, l.alert_pct, l.account_prefix) };
  });
  const span = Date.parse(b.end_date) - Date.parse(b.start_date);
  const elapsed = Math.min(1, Math.max(0, (Date.parse(today()) - Date.parse(b.start_date)) / span));
  const sum = (f, k) => rows.filter(f).reduce((s, r) => s + r[k], 0);
  const exp = (r) => !r.account_prefix.startsWith('7');
  const inc = (r) => r.account_prefix.startsWith('7');
  return {
    ...b, lines: rows, elapsed_pct: Math.round(elapsed * 1000) / 10,
    totals: { expenses: sum(exp, 'amount'), expenses_actual: sum(exp, 'actual'), income: sum(inc, 'amount'), income_actual: sum(inc, 'actual') },
  };
}

export async function createBudget({ name, start_date, end_date, lines = [] }, who) {
  if (!name?.trim() || !isDate(start_date) || !isDate(end_date) || end_date <= start_date) throw new HttpError(400, 'name, start_date < end_date are required');
  const id = await tx(async (c) => {
    const { rows: [b] } = await c.query('INSERT INTO accounting_budgets (name, start_date, end_date, created_by) VALUES ($1, $2, $3, $4) RETURNING id',
      [name.trim(), start_date, end_date, who.name]);
    await writeLines(c, b.id, lines);
    await audit(c, who, 'budget.create', 'budget', b.id, { name });
    return b.id;
  });
  return budgetReport(id);
}

async function writeLines(c, id, lines) {
  await c.query('DELETE FROM accounting_budget_lines WHERE budget_id = $1', [id]);
  const seen = new Set();
  for (const [i, l] of lines.entries()) {
    const prefix = String(l.account_prefix ?? '').trim();
    if (!/^[1-9]\d{0,11}$/.test(prefix)) throw new HttpError(400, `Line ${i + 1}: account or group of accounts (e.g. 6052 or 66)`);
    if (seen.has(prefix)) throw new HttpError(400, `Line ${i + 1}: ${prefix} appears twice`);
    seen.add(prefix);
    await c.query('INSERT INTO accounting_budget_lines (budget_id, account_prefix, label, amount, alert_pct) VALUES ($1, $2, $3, $4, $5)',
      [id, prefix, l.label || null, Math.max(0, int(l.amount)), Math.min(200, Math.max(1, int(l.alert_pct) || 90))]);
  }
}

export async function updateLines(id, lines, who) {
  await tx(async (c) => {
    const { rows: [b] } = await c.query('SELECT * FROM accounting_budgets WHERE id = $1 FOR UPDATE', [id]);
    if (!b) throw new HttpError(404, 'Budget not found');
    if (b.status === 'approved') throw new HttpError(409, 'An approved budget is frozen: create a revised budget');
    await writeLines(c, id, lines ?? []);
    await audit(c, who, 'budget.lines', 'budget', Number(id), { lines: lines?.length ?? 0 });
  });
  return budgetReport(id);
}

/** Starts the lines from the actual figures of a past period (3-digit accounts of classes 6 and 7), increased by `increase_pct` */
export async function fromActuals(id, { from, to, increase_pct = 0 }, who) {
  if (!isDate(from) || !isDate(to)) throw new HttpError(400, 'from and to are required');
  const { rows } = await query(`
    SELECT substr(x.account_code, 1, 3) AS prefix, SUM(x.debit - x.credit)::float AS amount
    FROM accounting_lines x JOIN accounting_entries e ON e.id = x.entry_id
    WHERE e.status = 'posted' AND e.journal_code <> 'AN' AND e.entry_date >= $1 AND e.entry_date <= $2 AND substr(x.account_code, 1, 1) IN ('6', '7')
    GROUP BY 1 HAVING SUM(x.debit - x.credit) <> 0 ORDER BY 1`, [from, to]);
  const k = 1 + Number(increase_pct || 0) / 100;
  return updateLines(id, rows.map((r) => ({ account_prefix: r.prefix, amount: Math.round((Math.abs(r.amount) * k) / 1000) * 1000 })), who);
}

export async function approveBudget(id, who) {
  const { rows: [b] } = await query(`UPDATE accounting_budgets SET status = 'approved', approved_by = $2, approved_at = now()
                                     WHERE id = $1 AND status = 'draft' RETURNING *`, [id, who.name]);
  if (!b) throw new HttpError(409, 'Only a draft budget can be approved');
  await audit({ query }, who, 'budget.approve', 'budget', b.id);
  return budgetReport(id);
}

export async function deleteBudget(id, who) {
  const { rowCount } = await query("DELETE FROM accounting_budgets WHERE id = $1 AND status = 'draft'", [id]);
  if (!rowCount) throw new HttpError(409, 'Only a draft budget can be deleted');
  await audit({ query }, who, 'budget.delete', 'budget', Number(id));
}

/** Lines of the approved budgets running today that reached their alert threshold or went over */
export async function budgetAlerts() {
  const { rows: budgets } = await query("SELECT * FROM accounting_budgets WHERE status = 'approved' AND start_date <= $1 AND end_date >= $1", [today()]);
  const out = [];
  for (const b of budgets) {
    const r = await budgetReport(b.id);
    for (const l of r.lines) if (['warning', 'over'].includes(l.status)) out.push({ budget_id: b.id, budget: b.name, ...l });
  }
  return out;
}

/** Would spending `amount` on `account` at `date` exceed an approved budget line? (shown when approving a purchase) */
export async function budgetWarnings(db, account, amount, date) {
  const { rows: lines } = await db.query(`
    SELECT l.*, b.name AS budget, b.start_date, b.end_date FROM accounting_budget_lines l JOIN accounting_budgets b ON b.id = l.budget_id
    WHERE b.status = 'approved' AND b.start_date <= $1 AND b.end_date >= $1 AND $2 LIKE l.account_prefix || '%'`, [date, account]);
  const out = [];
  for (const l of lines) {
    const act = (await actuals(l, [l], db)).get(l.account_prefix) ?? 0;
    if (act + amount > l.amount) out.push({ budget: l.budget, account_prefix: l.account_prefix, budgeted: l.amount, actual: act, after: act + amount });
  }
  return out;
}
