import { query } from '../../db/pool.js';
import { getSettings, today } from './engine.js';
import { balanceOf, fiscalYear, NOT_CARRIED } from './ledger.service.js';
import { syncStatus } from './sync.service.js';
import { budgetAlerts } from './budget.service.js';
import { monthSeries } from '../../db/series.js';

/** Accounting dashboard: cash position, what is owed both ways, result of the year, things waiting for someone */
export async function summary() {
  const s = await getSettings();
  let fy = null;
  try { fy = await fiscalYear(); } catch { /* no fiscal year yet */ }
  const now = today();

  const { rows: treasury } = await query(`
    SELECT ta.*, COALESCE(b.balance, 0)::float AS balance,
           (SELECT cs.id FROM accounting_cash_sessions cs WHERE cs.treasury_account_id = ta.id AND cs.status = 'open') AS open_session_id
    FROM accounting_treasury_accounts ta
    LEFT JOIN (SELECT l.account_code, SUM(l.debit - l.credit) AS balance FROM accounting_lines l
               JOIN accounting_entries e ON e.id = l.entry_id
               WHERE e.status = 'posted' AND ${NOT_CARRIED} GROUP BY l.account_code) b ON b.account_code = ta.account_code
    WHERE ta.is_active ORDER BY ta.kind, ta.name`);

  const [receivables, payables, assetPayables, staff, social, state] = await Promise.all(
    [s['account.students'], '401', '481', '42', '43', '44'].map((p) => balanceOf(p, now)));

  let result = null;
  let monthly = [];
  if (fy) {
    const { rows: [r] } = await query(`
      SELECT COALESCE(SUM(l.credit - l.debit) FILTER (WHERE substr(l.account_code, 1, 1) = '7'), 0)::float AS income,
             COALESCE(SUM(l.debit - l.credit) FILTER (WHERE substr(l.account_code, 1, 1) = '6'), 0)::float AS expenses,
             COALESCE(SUM(l.credit - l.debit) FILTER (WHERE substr(l.account_code, 1, 1) = '8'), 0)::float AS hao
      FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
      WHERE e.status = 'posted' AND e.fiscal_year_id = $1`, [fy.id]);
    result = { ...r, net: r.income - r.expenses + r.hao };
    const { rows } = await query(`
      SELECT to_char(e.entry_date, 'YYYY-MM') AS month,
             COALESCE(SUM(l.credit - l.debit) FILTER (WHERE substr(l.account_code, 1, 1) = '7'), 0)::float AS income,
             COALESCE(SUM(l.debit - l.credit) FILTER (WHERE substr(l.account_code, 1, 1) = '6'), 0)::float AS expenses
      FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
      WHERE e.status = 'posted' AND e.fiscal_year_id = $1 AND e.journal_code <> 'AN'
      GROUP BY 1 ORDER BY 1`, [fy.id]);
    const byMonth = new Map(rows.map((m) => [m.month, m]));
    const last = (now < String(fy.end_date) ? now : String(fy.end_date)).slice(0, 7);
    monthly = monthSeries(String(fy.start_date).slice(0, 7), last).map((m) => byMonth.get(m) ?? { month: m, income: 0, expenses: 0 });
  }

  const { rows: [todo] } = await query(`
    SELECT (SELECT count(*)::int FROM accounting_entries WHERE status = 'draft') AS drafts,
           (SELECT count(*)::int FROM accounting_supplier_invoices WHERE status = 'requested') AS invoices_to_approve,
           (SELECT count(*)::int FROM accounting_purchase_orders WHERE status = 'draft') AS orders_to_approve,
           (SELECT count(*)::int FROM accounting_supplier_invoices WHERE status = 'approved' AND due_date < $1) AS invoices_overdue,
           (SELECT count(*)::int FROM accounting_payroll_runs WHERE status <> 'paid') AS payroll_open,
           (SELECT count(*)::int FROM accounting_cash_sessions WHERE status = 'open') AS open_sessions`, [now]);

  return {
    fiscal_year: fy, as_of: now, system: s['accounting.system'], school: { name: s['school.name'], country: s['school.country'] },
    treasury, treasury_total: treasury.reduce((a, t) => a + t.balance, 0),
    receivables, payables: -(payables + assetPayables), staff: -staff, social: -social, state: -state,
    result, monthly, todo: { ...todo, sync: (await syncStatus()).total }, budget_alerts: await budgetAlerts(),
  };
}
