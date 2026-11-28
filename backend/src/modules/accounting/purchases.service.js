import { query } from '../../db/pool.js';
import { HttpError } from '../../middleware/errors.js';
import { audit, createEntry, docNumber, flag, getSettings, int, isDate, thirdParty, today, tx } from './engine.js';
import { NOT_CARRIED } from './ledger.service.js';
import { resolveTreasury } from './treasury.service.js';
import { budgetWarnings } from './budget.service.js';

/**
 * Purchases: suppliers (sub-ledger 4011), purchase orders and supplier invoices.
 * Workflow with segregation of duties: requested (bursar / accountant) → approved (principal, never the requester)
 * → paid. The invoice is posted when approved:
 *   D 6xx expense (or 2x asset) HT  + D 4452 recoverable VAT (only if the school is VAT-registered)
 *   C 4011 supplier (TTC − withholding)  + C 4471 tax withheld at source (précompte)
 * Payment: D 4011 supplier / C treasury.
 */

const sameUser = (a, b) => a && b && Number(a) === Number(b);

// ---------- Suppliers ----------

export async function listSuppliers() {
  const { rows } = await query(`
    SELECT s.*, COALESCE(b.balance, 0)::float AS balance,
           (SELECT count(*)::int FROM accounting_supplier_invoices i WHERE i.supplier_id = s.id AND i.status = 'approved') AS open_invoices
    FROM accounting_suppliers s
    LEFT JOIN accounting_third_parties t ON t.supplier_id = s.id
    LEFT JOIN (SELECT l.third_party_id, SUM(l.credit - l.debit) AS balance FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
               WHERE e.status = 'posted' AND ${NOT_CARRIED} GROUP BY l.third_party_id) b ON b.third_party_id = t.id
    ORDER BY s.name`);
  return rows.map((r) => ({ ...r, withholding_rate: Number(r.withholding_rate) }));
}

export async function saveSupplier(id, b, who) {
  if (!b.name?.trim()) throw new HttpError(400, 'Missing: name');
  const rate = Number(b.withholding_rate || 0);
  if (!(rate >= 0 && rate <= 100)) throw new HttpError(400, 'withholding_rate is a percentage');
  const code = (b.code?.trim() || b.name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 12)) || `F${Date.now() % 100000}`;
  const vals = [code, b.name.trim(), b.niu || null, b.rccm || null, b.phone || null, b.email || null, b.address || null, b.expense_account || null, rate, b.is_active !== false];
  const { rows: [s] } = id
    ? await query(`UPDATE accounting_suppliers SET code = $2, name = $3, niu = $4, rccm = $5, phone = $6, email = $7, address = $8,
                   expense_account = $9, withholding_rate = $10, is_active = $11 WHERE id = $1 RETURNING *`, [id, ...vals])
    : await query(`INSERT INTO accounting_suppliers (code, name, niu, rccm, phone, email, address, expense_account, withholding_rate, is_active)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`, vals);
  if (!s) throw new HttpError(404, 'Supplier not found');
  if (id) await query('UPDATE accounting_third_parties SET name = $2 WHERE supplier_id = $1', [s.id, s.name]);
  await audit({ query }, who, id ? 'supplier.update' : 'supplier.create', 'supplier', s.id, { name: s.name });
  return s;
}

// ---------- Purchase orders ----------

export const ORDERS = {
  baseSql: `SELECT o.*, s.name AS supplier FROM accounting_purchase_orders o JOIN accounting_suppliers s ON s.id = o.supplier_id`,
  orderBy: 'order_date DESC, id DESC',
  searchColumns: ['number', 'supplier', 'description'],
  filters: ['status', 'supplier_id'],
};

export async function getOrder(id) {
  const { rows: [o] } = await query(`SELECT * FROM (${ORDERS.baseSql}) t WHERE t.id = $1`, [id]);
  if (!o) throw new HttpError(404, 'Purchase order not found');
  const { rows: lines } = await query('SELECT * FROM accounting_po_lines WHERE po_id = $1 ORDER BY id', [id]);
  return { ...o, lines };
}

export async function createOrder({ supplier_id, order_date = today(), expected_date, description, lines }, who) {
  if (!supplier_id) throw new HttpError(400, 'Missing: supplier_id');
  if (!isDate(order_date)) throw new HttpError(400, 'order_date must be YYYY-MM-DD');
  if (!Array.isArray(lines) || !lines.length) throw new HttpError(400, 'Add at least one line');
  const clean = lines.map((l, i) => {
    if (!l.description?.trim() || !(int(l.quantity) > 0) || !(int(l.unit_price) >= 0)) throw new HttpError(400, `Line ${i + 1}: description, quantity and unit price`);
    return [l.description.trim(), l.account_code || null, int(l.quantity), int(l.unit_price)];
  });
  const id = await tx(async (c) => {
    const number = await docNumber(c, 'BC', order_date);
    const total = clean.reduce((s, l) => s + l[2] * l[3], 0);
    const { rows: [o] } = await c.query(`INSERT INTO accounting_purchase_orders (number, supplier_id, order_date, expected_date, description, total, requested_by, requested_by_id)
                                         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [number, supplier_id, order_date, expected_date || null, description || null, total, who.name, who.id]);
    for (const l of clean) await c.query('INSERT INTO accounting_po_lines (po_id, description, account_code, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)', [o.id, ...l]);
    await audit(c, who, 'po.create', 'purchase_order', o.id, { number, total });
    return o.id;
  });
  return getOrder(id);
}

export async function decideOrder(id, decision, who) {
  const o = await getOrder(id);
  const next = { approve: ['draft', 'approved'], reject: ['draft', 'cancelled'], receive: ['approved', 'received'], cancel: ['approved', 'cancelled'] }[decision];
  if (!next) throw new HttpError(400, 'Unknown action');
  if (o.status !== next[0]) throw new HttpError(409, `A ${o.status} order cannot be ${decision}d`);
  if (decision === 'approve' && sameUser(o.requested_by_id, who.id) && who.role !== 'admin') throw new HttpError(403, 'Segregation of duties: the person who requested an order cannot approve it');
  const warnings = decision === 'approve'
    ? (await Promise.all(o.lines.filter((l) => l.account_code).map((l) => budgetWarnings({ query }, l.account_code, l.amount, o.order_date)))).flat() : [];
  await query(`UPDATE accounting_purchase_orders SET status = $2 ${decision === 'approve' ? ', approved_by = $3, approved_at = now()' : ''} WHERE id = $1`,
    decision === 'approve' ? [id, next[1], who.name] : [id, next[1]]);
  await audit({ query }, who, `po.${decision}`, 'purchase_order', Number(id));
  return { ...(await getOrder(id)), budget_warnings: warnings };
}

// ---------- Supplier invoices ----------

export const INVOICES = {
  baseSql: `
    SELECT i.*, s.name AS supplier, o.number AS po_number, e.number AS entry_number, (i.amount_ttc - i.withholding - i.paid) AS remaining,
           (i.status = 'approved' AND i.due_date < CURRENT_DATE) AS overdue
    FROM accounting_supplier_invoices i JOIN accounting_suppliers s ON s.id = i.supplier_id
    LEFT JOIN accounting_purchase_orders o ON o.id = i.po_id LEFT JOIN accounting_entries e ON e.id = i.entry_id`,
  orderBy: 'invoice_date DESC, id DESC',
  searchColumns: ['number', 'supplier', 'supplier_ref', 'description'],
  filters: ['status', 'supplier_id'],
};
const numeric = (r) => ({ ...r, vat_rate: Number(r.vat_rate), withholding_rate: Number(r.withholding_rate), exchange_rate: r.exchange_rate === null ? null : Number(r.exchange_rate) });

export async function getSupplierInvoice(id) {
  const { rows: [i] } = await query(`SELECT * FROM (${INVOICES.baseSql}) t WHERE t.id = $1`, [id]);
  if (!i) throw new HttpError(404, 'Supplier invoice not found');
  const { rows: payments } = await query(`SELECT p.*, e.number AS entry_number FROM accounting_supplier_payments p
                                          LEFT JOIN accounting_entries e ON e.id = p.entry_id WHERE p.invoice_id = $1 ORDER BY p.paid_at`, [id]);
  return { ...numeric(i), payments };
}

/** Recorded as "requested": nothing is posted until someone else approves it */
export async function createSupplierInvoice(b, who) {
  const s = await getSettings();
  if (!b.supplier_id || !b.description?.trim()) throw new HttpError(400, 'Missing: supplier_id, description');
  const invoice_date = b.invoice_date || today();
  const due_date = b.due_date || invoice_date;
  if (!isDate(invoice_date) || !isDate(due_date) || due_date < invoice_date) throw new HttpError(400, 'Dates: invoice_date ≤ due_date (YYYY-MM-DD)');
  const { rows: [sup] } = await query('SELECT * FROM accounting_suppliers WHERE id = $1', [b.supplier_id]);
  if (!sup) throw new HttpError(404, 'Supplier not found');
  const account = b.account_code || sup.expense_account;
  const { rows: [acc] } = await query("SELECT * FROM accounting_accounts WHERE code = $1 AND is_active AND substr(code, 1, 1) IN ('2', '6')", [account ?? '']);
  if (!acc) throw new HttpError(400, 'Choose an expense (class 6) or fixed-asset (class 2) account');
  // Foreign currency: the amount in FCFA at the given rate (EUR has a fixed parity)
  const currency = (b.currency || 'XAF').toUpperCase();
  let rate = null;
  let ht = int(b.amount_ht);
  if (currency !== 'XAF') {
    rate = Number(b.exchange_rate || s[`rate.${currency}`]);
    if (!(rate > 0) || !(Number(b.currency_amount) > 0)) throw new HttpError(400, `Give the amount in ${currency} and its exchange rate`);
    ht = Math.round(Number(b.currency_amount) * rate);
  }
  if (!(ht > 0)) throw new HttpError(400, 'amount_ht must be positive');
  const vatRate = Number(b.vat_rate ?? 0);
  const vat = Math.round((ht * vatRate) / 100);
  const ttc = ht + vat;
  const whRate = Number(b.withholding_rate ?? sup.withholding_rate ?? 0);
  const withholding = Math.round((ht * whRate) / 100);
  const id = await tx(async (c) => {
    const number = await docNumber(c, 'FF', invoice_date);
    const { rows: [i] } = await c.query(`
      INSERT INTO accounting_supplier_invoices (number, supplier_id, po_id, supplier_ref, invoice_date, due_date, description, account_code, amount_ht,
        vat_rate, vat, amount_ttc, withholding_rate, withholding, currency, currency_amount, exchange_rate, requested_by, requested_by_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING id`,
    [number, sup.id, b.po_id || null, b.supplier_ref || null, invoice_date, due_date, b.description.trim(), acc.code, ht, vatRate, vat, ttc, whRate, withholding,
      currency, currency !== 'XAF' ? Number(b.currency_amount) : null, rate, who.name, who.id]);
    await audit(c, who, 'supplier_invoice.create', 'supplier_invoice', i.id, { number, amount_ttc: ttc });
    return i.id;
  });
  return getSupplierInvoice(id);
}

export async function approveSupplierInvoice(id, who) {
  const s = await getSettings();
  const out = await tx(async (c) => {
    const { rows: [i] } = await c.query('SELECT * FROM accounting_supplier_invoices WHERE id = $1 FOR UPDATE', [id]);
    if (!i) throw new HttpError(404, 'Supplier invoice not found');
    if (i.status !== 'requested') throw new HttpError(409, 'Only a requested invoice can be approved');
    if (sameUser(i.requested_by_id, who.id) && who.role !== 'admin') throw new HttpError(403, 'Segregation of duties: the person who recorded the invoice cannot approve it');
    const { rows: [sup] } = await c.query('SELECT * FROM accounting_suppliers WHERE id = $1', [i.supplier_id]);
    const isAsset = i.account_code.startsWith('2');
    const tp = await thirdParty(c, 'supplier', sup.id);
    const vatSubject = flag(s, 'tax.vat_subject');
    // Not VAT-registered (most schools): VAT can't be recovered, it is part of the cost
    const lines = [{ account: i.account_code, debit: vatSubject ? i.amount_ht : i.amount_ttc, label: i.description }];
    if (vatSubject && i.vat) lines.push({ account: s[isAsset ? 'account.vat_deductible_assets' : 'account.vat_deductible'], debit: i.vat });
    lines.push({ account: s[isAsset ? 'account.asset_suppliers' : 'account.suppliers'], third_party_id: tp, credit: i.amount_ttc - i.withholding, due_date: i.due_date });
    if (i.withholding) lines.push({ account: s['account.withholding'], credit: i.withholding, label: `Précompte ${Number(i.withholding_rate)} %` });
    const entryId = await createEntry(c, { journal: 'AC', date: String(i.invoice_date).slice(0, 10), label: `Facture ${sup.name} ${i.supplier_ref ?? ''} — ${i.description}`.replace(/\s+/g, ' '),
      reference: i.supplier_ref || i.number, lines, source: { type: 'supplier_invoice', id: i.id, amount: i.amount_ttc }, user: who });
    await c.query(`UPDATE accounting_supplier_invoices SET status = 'approved', approved_by = $2, approved_by_id = $3, approved_at = now(), entry_id = $4 WHERE id = $1`,
      [id, who.name, who.id, entryId]);
    await audit(c, who, 'supplier_invoice.approve', 'supplier_invoice', i.id, { entry_id: entryId });
    return budgetWarnings(c, i.account_code, 0, String(i.invoice_date).slice(0, 10));
  });
  return { ...(await getSupplierInvoice(id)), budget_warnings: out };
}

export async function rejectSupplierInvoice(id, reason, who) {
  if (!reason?.trim()) throw new HttpError(400, 'A reason is required');
  const { rows: [i] } = await query(`UPDATE accounting_supplier_invoices SET status = 'rejected', reject_reason = $2, approved_by = $3, approved_at = now()
                                     WHERE id = $1 AND status = 'requested' RETURNING id`, [id, reason.trim(), who.name]);
  if (!i) throw new HttpError(409, 'Only a requested invoice can be rejected');
  await audit({ query }, who, 'supplier_invoice.reject', 'supplier_invoice', Number(id), { reason });
  return getSupplierInvoice(id);
}

export async function paySupplierInvoice(id, { amount, method = 'bank_transfer', treasury_account, paid_at = today(), reference }, who) {
  if (!isDate(paid_at) || paid_at > today()) throw new HttpError(400, 'paid_at must be a date, not in the future');
  if (method !== 'cash' && !reference) throw new HttpError(400, 'A reference (transfer, cheque number, transaction id) is required');
  await tx(async (c) => {
    const s = await getSettings(c);
    const { rows: [i] } = await c.query('SELECT * FROM accounting_supplier_invoices WHERE id = $1 FOR UPDATE', [id]);
    if (!i) throw new HttpError(404, 'Supplier invoice not found');
    if (i.status !== 'approved') throw new HttpError(409, i.status === 'paid' ? 'Already paid' : 'Only an approved invoice can be paid');
    const due = i.amount_ttc - i.withholding - i.paid;
    const value = amount ? int(amount) : due;
    if (!(value > 0) || value > due) throw new HttpError(400, `The amount must be between 1 and ${due} FCFA`);
    const t = await resolveTreasury(c, { account: treasury_account, method });
    const { rows: [sup] } = await c.query('SELECT * FROM accounting_suppliers WHERE id = $1', [i.supplier_id]);
    const tp = await thirdParty(c, 'supplier', sup.id);
    const payable = s[i.account_code.startsWith('2') ? 'account.asset_suppliers' : 'account.suppliers'];
    const { rows: [p] } = await c.query(`INSERT INTO accounting_supplier_payments (invoice_id, paid_at, amount, treasury_account, method, reference, created_by)
                                         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [i.id, paid_at, value, t.account_code, method, reference || null, who.name]);
    const entryId = await createEntry(c, { journal: t.journal_code, date: paid_at, label: `Règlement ${sup.name} — ${i.number}`, reference: reference || i.number,
      lines: [{ account: payable, third_party_id: tp, debit: value }, { account: t.account_code, credit: value }], source: { type: 'supplier_payment', id: p.id, amount: value }, user: who });
    await c.query('UPDATE accounting_supplier_payments SET entry_id = $2 WHERE id = $1', [p.id, entryId]);
    // status first: MySQL applies SET assignments left to right (it would see the new "paid")
    await c.query(`UPDATE accounting_supplier_invoices SET status = CASE WHEN paid + $2 >= amount_ttc - withholding THEN 'paid' ELSE status END, paid = paid + $2 WHERE id = $1`, [i.id, value]);
    await audit(c, who, 'supplier_invoice.pay', 'supplier_invoice', i.id, { amount: value, entry_id: entryId });
  });
  return getSupplierInvoice(id);
}
