/**
 * Access rules of the accounting API (method + path → permission), added to the app's deny-by-default table.
 * Several permissions = any of them. Paths are relative to /api.
 */
const A = '/accounting';
const r = (s) => new RegExp(`^${A}${s}`);

export const ACCOUNTING_ACCESS = [
  ['GET', r('/settings$'), 'accounting:read'],
  ['WRITE', r('/settings$'), 'accounting:settings'],
  ['GET', r('/(summary|accounts|journals|fiscal-years|entries|ledger|trial-balance|third-parties|statements|sync)(/|$)'), ['accounting:read', 'audit:read']],
  ['WRITE', r('/accounts(/|$)'), 'accounting:write'],
  ['POST', r('/entries/\\d+/(post|reverse)$'), 'accounting:post'],
  ['WRITE', r('/entries(/|$)'), 'accounting:write'],
  ['POST', r('/sync$'), ['accounting:write', 'accounting:post']],
  ['WRITE', r('/fiscal-years(/|$)'), 'accounting:close'],

  ['GET', r('/receivables(/|$)'), ['accounting:read', 'receivables:write', 'cash:operate']],
  ['POST', r('/receivables/receipts$'), ['receivables:write', 'cash:operate']],     // the cashier issues receipts
  ['WRITE', r('/receivables(/|$)'), 'receivables:write'],

  ['GET', r('/treasury(/|$)'), ['accounting:read', 'treasury:write', 'cash:operate']],
  ['WRITE', r('/treasury/sessions(/|$)'), ['cash:operate', 'treasury:write']],
  ['WRITE', r('/treasury(/|$)'), 'treasury:write'],

  ['GET', r('/(suppliers|purchase-orders|supplier-invoices)(/|$)'), ['accounting:read', 'purchases:write', 'purchases:approve']],
  ['POST', r('/(purchase-orders|supplier-invoices)/\\d+/(approve|reject)$'), 'purchases:approve'],
  ['WRITE', r('/(suppliers|purchase-orders|supplier-invoices)(/|$)'), 'purchases:write'],

  ['GET', r('/payroll(/|$)'), 'payroll:read'],
  ['POST', r('/payroll/runs/\\d+/(validate|pay)$'), 'payroll:validate'],
  ['WRITE', r('/payroll(/|$)'), 'payroll:write'],

  ['GET', r('/assets(/|$)'), ['accounting:read', 'assets:write']],
  ['WRITE', r('/assets(/|$)'), 'assets:write'],

  ['GET', r('/budgets(/|$)'), ['accounting:read', 'budget:write', 'budget:approve']],
  ['POST', r('/budgets/\\d+/approve$'), 'budget:approve'],
  ['WRITE', r('/budgets(/|$)'), 'budget:write'],

  ['GET', r('/taxes(/|$)'), ['accounting:read', 'taxes:write']],
  ['WRITE', r('/taxes(/|$)'), 'taxes:write'],

  ['GET', r('/audit(/|$)'), 'audit:read'],
  ['GET', r('/exports(/|$)'), ['audit:read', 'accounting:read']],
];
