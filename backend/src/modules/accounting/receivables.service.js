import { query } from '../../db/pool.js';
import { HttpError } from '../../middleware/errors.js';
import { syncStatus as syncRegistration } from '../finances/finances.service.js';
import { audit, createEntry, docNumber, getSettings, int, isDate, reverseEntry, thirdParty, today, tx } from './engine.js';
import { NOT_CARRIED } from './ledger.service.js';
import { resolveTreasury } from './treasury.service.js';

/**
 * Student receivables (comptes clients 4111, one sub-ledger account per student).
 * Tuition is billed by the rules engine from the registrations; this module adds the other fees
 * (exam, canteen, transport…), discounts and scholarships, receipts for those fees, the aged balance and dunning.
 */

const FEE_KINDS = ['registration', 'exam', 'uniform', 'transport', 'canteen', 'activity', 'insurance', 'other'];
const DISCOUNT_KINDS = ['scholarship', 'sibling', 'staff', 'merit', 'other'];

// ---------- Fee schedule ----------

export async function listFeeItems() {
  return (await query(`SELECT f.*, a.label AS account_label,
                       (SELECT count(*)::int FROM accounting_invoice_lines il WHERE il.fee_item_id = f.id) AS used
                       FROM accounting_fee_items f JOIN accounting_accounts a ON a.code = f.account_code ORDER BY f.kind, f.label`)).rows;
}

export async function saveFeeItem(id, b, who) {
  if (!b.code?.trim() || !b.label?.trim()) throw new HttpError(400, 'Missing: code, label');
  if (!FEE_KINDS.includes(b.kind)) throw new HttpError(400, `kind must be one of ${FEE_KINDS.join(', ')}`);
  if (!(int(b.amount) >= 0)) throw new HttpError(400, 'amount must be a whole number of FCFA');
  const { rowCount } = await query("SELECT 1 FROM accounting_accounts WHERE code = $1 AND substr(code, 1, 1) = '7'", [b.account_code]);
  if (!rowCount) throw new HttpError(400, 'The revenue account must be a class 7 account');
  const vals = [b.code.trim(), b.label.trim(), b.kind, int(b.amount), b.account_code, b.level || null, b.academic_year || null, b.is_active !== false];
  const { rows: [f] } = id
    ? await query(`UPDATE accounting_fee_items SET code = $2, label = $3, kind = $4, amount = $5, account_code = $6, level = $7, academic_year = $8, is_active = $9
                   WHERE id = $1 RETURNING *`, [id, ...vals])
    : await query(`INSERT INTO accounting_fee_items (code, label, kind, amount, account_code, level, academic_year, is_active)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`, vals);
  if (!f) throw new HttpError(404, 'Fee not found');
  await audit({ query }, who, id ? 'fee.update' : 'fee.create', 'fee_item', f.id, { code: f.code, amount: f.amount });
  return f;
}

export async function deleteFeeItem(id, who) {
  const { rowCount: used } = await query('SELECT 1 FROM accounting_invoice_lines WHERE fee_item_id = $1 LIMIT 1', [id]);
  if (used) throw new HttpError(409, 'This fee has been billed: deactivate it instead');
  const { rowCount } = await query('DELETE FROM accounting_fee_items WHERE id = $1', [id]);
  if (!rowCount) throw new HttpError(404, 'Fee not found');
  await audit({ query }, who, 'fee.delete', 'fee_item', Number(id));
}

// ---------- Invoices for other fees ----------

export const INVOICES = {
  baseSql: `
    SELECT i.*, s.matricule, s.last_name || ' ' || s.first_name AS student, e.number AS entry_number,
           (SELECT string_agg(il.label, ', ' ORDER BY il.id) FROM accounting_invoice_lines il WHERE il.invoice_id = i.id) AS summary
    FROM accounting_invoices i JOIN students s ON s.id = i.student_id LEFT JOIN accounting_entries e ON e.id = i.entry_id`,
  orderBy: 'issue_date DESC, id DESC',
  searchColumns: ['number', 'student', 'matricule', 'summary'],
  filters: ['status', 'student_id', 'academic_year'],
};

export async function getInvoice(id) {
  const { rows: [inv] } = await query(`SELECT * FROM (${INVOICES.baseSql}) t WHERE t.id = $1`, [id]);
  if (!inv) throw new HttpError(404, 'Invoice not found');
  const { rows: lines } = await query('SELECT * FROM accounting_invoice_lines WHERE invoice_id = $1 ORDER BY id', [id]);
  return { ...inv, lines };
}

/** Inside a transaction: bills one student. D 4111 student (net, due date) + D 706900 discount / C revenue per line */
async function invoiceIn(c, { student_id, academic_year, issue_date, due_date, label, lines }, who) {
  if (!student_id) throw new HttpError(400, 'Missing: student_id');
  issue_date ||= today();
  due_date ||= issue_date;
  if (!isDate(issue_date) || !isDate(due_date) || due_date < issue_date) throw new HttpError(400, 'Dates: issue_date ≤ due_date, as YYYY-MM-DD');
  if (!Array.isArray(lines) || !lines.length) throw new HttpError(400, 'Add at least one fee');
  const { rows: items } = await c.query('SELECT * FROM accounting_fee_items');
  const byId = new Map(items.map((f) => [f.id, f]));
  const clean = lines.map((l, i) => {
    const fee = l.fee_item_id ? byId.get(Number(l.fee_item_id)) : null;
    if (l.fee_item_id && !fee) throw new HttpError(400, `Line ${i + 1}: unknown fee`);
    const quantity = Math.max(1, int(l.quantity || 1));
    const unit = l.unit_price !== undefined && l.unit_price !== '' ? int(l.unit_price) : fee?.amount ?? 0;
    const discount = int(l.discount);
    const account = l.account_code || fee?.account_code;
    if (!account) throw new HttpError(400, `Line ${i + 1}: choose a fee or a revenue account`);
    if (discount < 0 || discount > quantity * unit) throw new HttpError(400, `Line ${i + 1}: the discount exceeds the amount`);
    return { fee_item_id: fee?.id ?? null, label: (l.label || fee?.label || '').trim(), account_code: account, quantity, unit_price: unit, discount, amount: quantity * unit - discount };
  });
  const total = clean.reduce((s, l) => s + l.quantity * l.unit_price, 0);
  const discount = clean.reduce((s, l) => s + l.discount, 0);
  if (total - discount <= 0) throw new HttpError(400, 'The invoice total must be positive');
  const s = await getSettings(c);
  const number = await docNumber(c, 'FAC', issue_date);
  const tp = await thirdParty(c, 'student', student_id);
  const { rows: [st] } = await c.query("SELECT last_name || ' ' || first_name AS name FROM students WHERE id = $1", [student_id]);
  const entryLines = [
    { account: s['account.students'], third_party_id: tp, debit: total - discount, due_date },
    ...(discount ? [{ account: s['account.discounts'], debit: discount }] : []),
    ...clean.map((l) => ({ account: l.account_code, credit: l.quantity * l.unit_price, label: l.label })),
  ];
  const { rows: [inv] } = await c.query(`
    INSERT INTO accounting_invoices (number, student_id, academic_year, issue_date, due_date, label, total, discount, net, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
  [number, student_id, academic_year || null, issue_date, due_date, label || null, total, discount, total - discount, who.name]);
  for (const l of clean) {
    await c.query(`INSERT INTO accounting_invoice_lines (invoice_id, fee_item_id, label, account_code, quantity, unit_price, discount, amount)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [inv.id, l.fee_item_id, l.label, l.account_code, l.quantity, l.unit_price, l.discount, l.amount]);
  }
  const entryId = await createEntry(c, { journal: 'VT', date: issue_date, label: `Facture ${number} — ${st.name}${label ? ` — ${label}` : ''}`,
    reference: number, lines: entryLines, source: { type: 'invoice', id: inv.id, amount: total - discount }, user: who });
  await c.query('UPDATE accounting_invoices SET entry_id = $2 WHERE id = $1', [inv.id, entryId]);
  await audit(c, who, 'invoice.create', 'invoice', inv.id, { number, student_id, net: total - discount });
  return inv.id;
}

export async function createInvoice(body, who) {
  const id = await tx((c) => invoiceIn(c, body, who));
  return getInvoice(id);
}

/** Bills one fee to every student of a class (or of a level) for a year: exam fees for all Terminale classes… */
export async function bulkInvoice({ fee_item_id, class_id, level, academic_year, issue_date, due_date, unit_price }, who) {
  if (!fee_item_id) throw new HttpError(400, 'Missing: fee_item_id');
  if (!class_id && !level) throw new HttpError(400, 'Choose a class or a level');
  const { rows: regs } = await query(`
    SELECT r.student_id, r.academic_year FROM registrations r JOIN classes c ON c.id = r.class_id
    WHERE r.status <> 'cancelled' AND ($1::int IS NULL OR r.class_id = $1::int) AND ($2::text IS NULL OR c.level = $2::text)
      AND ($3::text IS NULL OR r.academic_year = $3::text)`, [class_id || null, level || null, academic_year || null]);
  if (!regs.length) throw new HttpError(404, 'No registered student matches');
  const ids = await tx(async (c) => {
    const out = [];
    for (const r of regs) {
      out.push(await invoiceIn(c, { student_id: r.student_id, academic_year: r.academic_year, issue_date, due_date,
        lines: [{ fee_item_id, unit_price }] }, who));
    }
    return out;
  });
  return { created: ids.length };
}

/** Cancelling an invoice reverses its entry (credit note, avoir) */
export async function cancelInvoice(id, reason, who) {
  if (!reason?.trim()) throw new HttpError(400, 'A reason is required');
  await tx(async (c) => {
    const { rows: [inv] } = await c.query('SELECT * FROM accounting_invoices WHERE id = $1 FOR UPDATE', [id]);
    if (!inv) throw new HttpError(404, 'Invoice not found');
    if (inv.status === 'cancelled') throw new HttpError(409, 'Already cancelled');
    const rev = await reverseEntry(c, inv.entry_id, { user: who, allowSource: true });
    await c.query("UPDATE accounting_invoices SET status = 'cancelled', cancel_entry_id = $2 WHERE id = $1", [id, rev]);
    await audit(c, who, 'invoice.cancel', 'invoice', Number(id), { reason });
  });
  return getInvoice(id);
}

// ---------- Receipts on a student account (fees other than tuition) ----------

export const RECEIPTS = {
  baseSql: `
    SELECT r.*, s.matricule, s.last_name || ' ' || s.first_name AS student, e.number AS entry_number
    FROM accounting_receipts r JOIN students s ON s.id = r.student_id LEFT JOIN accounting_entries e ON e.id = r.entry_id`,
  orderBy: 'received_at DESC, id DESC',
  searchColumns: ['number', 'student', 'matricule', 'reference'],
  filters: ['student_id', 'method'],
};

export async function createReceipt({ student_id, amount, method = 'cash', treasury_account, received_at, reference, label }, who) {
  amount = int(amount);
  if (!student_id || !(amount > 0)) throw new HttpError(400, 'student_id and a positive amount are required');
  received_at ||= today();
  if (!isDate(received_at) || received_at > today()) throw new HttpError(400, 'received_at must be a date, not in the future');
  if (method !== 'cash' && !reference) throw new HttpError(400, 'A reference (transaction id, cheque number…) is required for non-cash payments');
  const id = await tx(async (c) => {
    const s = await getSettings(c);
    const t = await resolveTreasury(c, { account: treasury_account, method });
    const tp = await thirdParty(c, 'student', student_id);
    const number = await docNumber(c, 'ENC', received_at);
    const { rows: [st] } = await c.query("SELECT last_name || ' ' || first_name AS name FROM students WHERE id = $1", [student_id]);
    const { rows: [r] } = await c.query(`
      INSERT INTO accounting_receipts (number, student_id, received_at, amount, treasury_account, method, reference, label, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`, [number, student_id, received_at, amount, t.account_code, method, reference || null, label || null, who.name]);
    const entryId = await createEntry(c, { journal: t.journal_code, date: received_at, label: `Encaissement ${number} — ${st.name}${label ? ` — ${label}` : ''}`,
      reference: reference || number, user: who, source: { type: 'receipt', id: r.id, amount },
      lines: [{ account: t.account_code, debit: amount }, { account: s['account.students'], third_party_id: tp, credit: amount }] });
    await c.query('UPDATE accounting_receipts SET entry_id = $2 WHERE id = $1', [r.id, entryId]);
    await audit(c, who, 'receipt.create', 'receipt', r.id, { number, amount, method });
    return r.id;
  });
  const { rows: [r] } = await query(`SELECT * FROM (${RECEIPTS.baseSql}) t WHERE t.id = $1`, [id]);
  return r;
}

// ---------- Discounts and scholarships on tuition ----------

export async function listDiscounts(q) {
  const { rows } = await query(`
    SELECT d.*, r.academic_year, r.student_id, r.tuition_fee AS net_fee, s.matricule, s.last_name || ' ' || s.first_name AS student, c.name AS class_name
    FROM accounting_discounts d JOIN registrations r ON r.id = d.registration_id
    JOIN students s ON s.id = r.student_id JOIN classes c ON c.id = r.class_id
    WHERE ($1::text IS NULL OR r.academic_year = $1::text) AND ($2::int IS NULL OR r.student_id = $2::int)
    ORDER BY d.created_at DESC`, [q.academic_year || null, q.student_id || null]);
  return rows;
}

/**
 * A discount lowers what the family owes (the registration's fee, which the Finances pages show), and the
 * rules engine re-bills the registration: C 706110 gross fee, D 706900 discount, D 4111 net.
 * `percent` is taken on the current fee. It can't go below what is already paid.
 */
export async function addDiscount({ registration_id, kind, amount, percent, reason }, who) {
  if (!DISCOUNT_KINDS.includes(kind)) throw new HttpError(400, `kind must be one of ${DISCOUNT_KINDS.join(', ')}`);
  return tx(async (c) => {
    const { rows: [r] } = await c.query('SELECT * FROM registrations WHERE id = $1 FOR UPDATE', [registration_id]);
    if (!r) throw new HttpError(404, 'Registration not found');
    if (r.status === 'cancelled') throw new HttpError(409, 'The registration is cancelled');
    const value = percent ? Math.round((r.tuition_fee * Number(percent)) / 100) : int(amount);
    if (!(value > 0)) throw new HttpError(400, 'Give a positive amount or percentage');
    const { rows: [b] } = await c.query('SELECT paid FROM registration_balances WHERE registration_id = $1', [r.id]);
    if (r.tuition_fee - value < b.paid) throw new HttpError(409, `The fee can't go below what is already paid (${b.paid} FCFA)`);
    const { rowCount: plan } = await c.query("SELECT 1 FROM instalment_plans WHERE registration_id = $1 AND status <> 'rejected'", [r.id]);
    if (plan) throw new HttpError(409, 'This registration has an instalment plan: remove the plan, grant the discount, then request the plan again');
    const { rows: [d] } = await c.query(`INSERT INTO accounting_discounts (registration_id, kind, amount, reason, created_by)
                                         VALUES ($1, $2, $3, $4, $5) RETURNING *`, [r.id, kind, value, reason || null, who.name]);
    await c.query('UPDATE registrations SET tuition_fee = tuition_fee - $2 WHERE id = $1', [r.id, value]);
    await syncRegistration(c, r.id); // status + 'registration.changed' → the books
    await audit(c, who, 'discount.create', 'discount', d.id, { registration_id: r.id, kind, amount: value });
    return d;
  });
}

export async function removeDiscount(id, who) {
  await tx(async (c) => {
    const { rows: [d] } = await c.query('SELECT * FROM accounting_discounts WHERE id = $1 FOR UPDATE', [id]);
    if (!d) throw new HttpError(404, 'Discount not found');
    await c.query('SELECT 1 FROM registrations WHERE id = $1 FOR UPDATE', [d.registration_id]);
    await c.query('DELETE FROM accounting_discounts WHERE id = $1', [id]);
    await c.query('UPDATE registrations SET tuition_fee = tuition_fee + $2 WHERE id = $1', [d.registration_id, d.amount]);
    await syncRegistration(c, d.registration_id);
    await audit(c, who, 'discount.delete', 'discount', d.id, { registration_id: d.registration_id, amount: d.amount });
  });
}

/** Families with several children registered the same year (shared guardian): candidates for a sibling discount */
export async function siblings(academicYear) {
  academicYear ||= (await query('SELECT MAX(academic_year) AS y FROM registrations')).rows[0]?.y;
  const { rows } = await query(`
    SELECT g.id AS guardian_id, g.last_name || ' ' || COALESCE(g.first_name, '') AS guardian, g.phone,
           r.id AS registration_id, s.id AS student_id, s.last_name || ' ' || s.first_name AS student, c.name AS class_name, r.tuition_fee,
           (SELECT COALESCE(SUM(d.amount), 0)::int FROM accounting_discounts d WHERE d.registration_id = r.id AND d.kind = 'sibling') AS sibling_discount
    FROM guardians g
    JOIN student_guardians sg ON sg.guardian_id = g.id
    JOIN registrations r ON r.student_id = sg.student_id AND r.academic_year = $1 AND r.status <> 'cancelled'
    JOIN students s ON s.id = r.student_id JOIN classes c ON c.id = r.class_id
    WHERE g.id IN (SELECT sg2.guardian_id FROM student_guardians sg2 JOIN registrations r2 ON r2.student_id = sg2.student_id
                   AND r2.academic_year = $1 AND r2.status <> 'cancelled' GROUP BY sg2.guardian_id HAVING count(DISTINCT r2.student_id) >= 2)
    ORDER BY guardian, r.tuition_fee DESC`, [academicYear]);
  const families = new Map();
  for (const r of rows) {
    if (!families.has(r.guardian_id)) families.set(r.guardian_id, { guardian_id: r.guardian_id, guardian: r.guardian.trim(), phone: r.phone, children: [] });
    const f = families.get(r.guardian_id);
    if (!f.children.some((ch) => ch.student_id === r.student_id)) f.children.push(r);
  }
  return [...families.values()];
}

// ---------- Aged balance (balance âgée) and dunning ----------

const BUCKETS = ['not_due', 'd0_30', 'd31_60', 'd61_90', 'over_90'];
const bucketOf = (days) => (days < 0 ? 'not_due' : days <= 30 ? 'd0_30' : days <= 60 ? 'd31_60' : days <= 90 ? 'd61_90' : 'over_90');
const daysBetween = (a, b) => Math.floor((Date.parse(b) - Date.parse(a)) / 86400000);

/**
 * Per student: the balance of their 4111 account, split by how late it is. What is due when comes from the documents
 * (tuition at registration or per approved instalment, invoices at their due date); payments settle the oldest first (FIFO).
 */
export async function agedBalance(q = {}) {
  const asOf = isDate(q.as_of) ? q.as_of : today();
  const s = await getSettings();
  const { rows: balances } = await query(`
    SELECT t.student_id, SUM(l.debit - l.credit)::float AS balance
    FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
    JOIN accounting_third_parties t ON t.id = l.third_party_id
    WHERE e.status = 'posted' AND e.entry_date <= $1 AND ${NOT_CARRIED} AND l.account_code = $2 AND t.kind = 'student'
    GROUP BY t.student_id HAVING SUM(l.debit - l.credit) <> 0`, [asOf, s['account.students']]);
  if (!balances.length) return { as_of: asOf, rows: [], totals: Object.fromEntries([...BUCKETS, 'balance'].map((b) => [b, 0])) };

  const ids = balances.map((b) => b.student_id);
  const [{ rows: regs }, { rows: inst }, { rows: invs }, { rows: info }, { rows: dun }] = await Promise.all([
    query(`SELECT r.id, r.student_id, r.tuition_fee, r.registered_at, r.academic_year, ip.status AS plan_status
           FROM registrations r LEFT JOIN instalment_plans ip ON ip.registration_id = r.id
           WHERE r.student_id = ANY($1) AND r.status <> 'cancelled'`, [ids]),
    query(`SELECT i.due_date, i.amount, ip.registration_id FROM instalments i JOIN instalment_plans ip ON ip.id = i.plan_id
           JOIN registrations r ON r.id = ip.registration_id WHERE ip.status = 'approved' AND r.student_id = ANY($1)`, [ids]),
    query(`SELECT student_id, due_date, net FROM accounting_invoices WHERE status = 'issued' AND student_id = ANY($1)`, [ids]),
    query(`SELECT s.id, s.matricule, s.last_name || ' ' || s.first_name AS student,
                  (SELECT c.name FROM registrations r JOIN classes c ON c.id = r.class_id WHERE r.student_id = s.id ORDER BY r.academic_year DESC LIMIT 1) AS class_name,
                  (SELECT c.id FROM registrations r JOIN classes c ON c.id = r.class_id WHERE r.student_id = s.id ORDER BY r.academic_year DESC LIMIT 1) AS class_id,
                  g.last_name || ' ' || COALESCE(g.first_name, '') AS guardian, g.phone AS guardian_phone, g.email AS guardian_email, g.address AS guardian_address
           FROM students s LEFT JOIN student_guardians sg ON sg.student_id = s.id AND sg.is_primary LEFT JOIN guardians g ON g.id = sg.guardian_id
           WHERE s.id = ANY($1)`, [ids]),
    query(`SELECT student_id, max(level)::int AS level, max(sent_at) AS sent_at FROM accounting_dunning_letters WHERE student_id = ANY($1) GROUP BY student_id`, [ids]),
  ]);
  const instByReg = new Map();
  for (const i of inst) (instByReg.get(i.registration_id) ?? instByReg.set(i.registration_id, []).get(i.registration_id)).push(i);
  const items = new Map(ids.map((id) => [id, []]));
  const day = (ts) => new Date(ts).toISOString().slice(0, 10);
  for (const r of regs) {
    const plan = r.plan_status === 'approved' ? instByReg.get(r.id) : null;
    if (plan?.length) plan.forEach((i) => items.get(r.student_id).push({ due: String(i.due_date).slice(0, 10), amount: i.amount }));
    else items.get(r.student_id).push({ due: day(r.registered_at), amount: r.tuition_fee });
  }
  for (const i of invs) items.get(i.student_id).push({ due: String(i.due_date).slice(0, 10), amount: i.net });
  const infoById = new Map(info.map((i) => [i.id, i]));
  const dunById = new Map(dun.map((d) => [d.student_id, d]));

  let rows = balances.map((b) => {
    const row = { student_id: b.student_id, ...infoById.get(b.student_id), balance: b.balance, ...Object.fromEntries(BUCKETS.map((k) => [k, 0])), overdue: 0, oldest_due: null };
    if (b.balance > 0) {
      const list = items.get(b.student_id).sort((x, y) => (x.due < y.due ? -1 : 1));
      const due = list.reduce((s2, i) => s2 + i.amount, 0);
      if (b.balance > due) list.push({ due: asOf, amount: b.balance - due }); // debits not explained by a document
      let paid = Math.max(0, list.reduce((s2, i) => s2 + i.amount, 0) - b.balance);
      for (const it of list) {
        const settled = Math.min(paid, it.amount);
        paid -= settled;
        const open = it.amount - settled;
        if (!open) continue;
        const k = bucketOf(daysBetween(it.due, asOf));
        row[k] += open;
        if (k !== 'not_due') { row.overdue += open; row.oldest_due ??= it.due; }
      }
    }
    const d = dunById.get(b.student_id);
    return { ...row, dunning_level: d?.level ?? 0, last_dunning_at: d?.sent_at ?? null, days_late: row.oldest_due ? daysBetween(row.oldest_due, asOf) : 0 };
  });
  const search = String(q.search ?? '').toLowerCase();
  if (search) rows = rows.filter((r) => `${r.student} ${r.matricule} ${r.class_name}`.toLowerCase().includes(search));
  if (q.class_id) rows = rows.filter((r) => String(r.class_id) === String(q.class_id));
  if (q.overdue_only === 'true') rows = rows.filter((r) => r.overdue > 0);
  if (q.min_days) rows = rows.filter((r) => r.days_late >= Number(q.min_days));
  rows.sort((a, b) => b.overdue - a.overdue || b.balance - a.balance);
  const totals = Object.fromEntries([...BUCKETS, 'balance', 'overdue'].map((k) => [k, rows.reduce((s2, r) => s2 + r[k], 0)]));
  return { as_of: asOf, rows, totals };
}

/** Records dunning letters (relances 1, 2, 3) and returns what the printed letters show */
export async function sendDunning({ student_ids, level }, who) {
  if (!Array.isArray(student_ids) || !student_ids.length) throw new HttpError(400, 'Choose at least one student');
  const aged = await agedBalance({});
  const s = await getSettings();
  const chosen = aged.rows.filter((r) => student_ids.map(Number).includes(r.student_id) && r.overdue > 0);
  if (!chosen.length) throw new HttpError(409, 'None of these students has an overdue amount');
  const letters = await tx(async (c) => {
    const out = [];
    for (const r of chosen) {
      const lvl = Math.min(3, Number(level) || r.dunning_level + 1);
      await c.query('INSERT INTO accounting_dunning_letters (student_id, level, balance, overdue, created_by) VALUES ($1, $2, $3, $4, $5)',
        [r.student_id, lvl, Math.round(r.balance), Math.round(r.overdue), who.name]);
      out.push({ ...r, level: lvl });
    }
    await audit(c, who, 'dunning.send', 'student', null, { count: out.length });
    return out;
  });
  return { school: { name: s['school.name'], address: s['school.address'], city: s['school.city'], niu: s['school.niu'] }, date: today(), letters };
}

/** Statement of a student account: every line of their sub-ledger, invoices, receipts and discounts */
export async function studentStatement(studentId) {
  const { rows: [st] } = await query('SELECT id, matricule, first_name, last_name FROM students WHERE id = $1', [studentId]);
  if (!st) throw new HttpError(404, 'Student not found');
  const { rows: lines } = await query(`
    SELECT e.id AS entry_id, e.number, e.entry_date, e.journal_code, e.label, e.reference, l.debit, l.credit, l.due_date
    FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
    JOIN accounting_third_parties t ON t.id = l.third_party_id
    WHERE t.student_id = $1 AND e.status = 'posted' AND ${NOT_CARRIED} ORDER BY e.entry_date, e.posted_seq`, [studentId]);
  let balance = 0;
  const withBalance = lines.map((l) => ({ ...l, balance: (balance += l.debit - l.credit) }));
  const [{ rows: invoices }, { rows: receipts }, discounts] = await Promise.all([
    query('SELECT * FROM accounting_invoices WHERE student_id = $1 ORDER BY issue_date DESC', [studentId]),
    query('SELECT * FROM accounting_receipts WHERE student_id = $1 ORDER BY received_at DESC', [studentId]),
    listDiscounts({ student_id: studentId }),
  ]);
  return { student: st, lines: withBalance, balance, invoices, receipts, discounts };
}
