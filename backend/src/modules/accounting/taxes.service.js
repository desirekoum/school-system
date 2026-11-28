import { query } from '../../db/pool.js';
import { HttpError } from '../../middleware/errors.js';
import { audit, createEntry, getSettings, int, isDate, parseJson, today, tx } from './engine.js';
import { NOT_CARRIED } from './ledger.service.js';
import { resolveTreasury } from './treasury.service.js';

/**
 * Tax and social declarations, computed from the books (balances at the end of the period):
 *   vat         443x collected − 445x deductible − 4449 credit brought forward. Declaring posts the settlement (OD):
 *               D 443x / C 445x, C 4449 credit used, then C 4441 VAT due or D 4449 new credit.
 *   withholding 4471 tax withheld on suppliers (précompte)        → paid to the tax office
 *   payroll     4472 IRPP + CAC, 4478 RAV, TDL, CFC, FNE           → paid to the tax office
 *   social      431x CNPS / CNSS contributions                     → paid to the social security fund
 *   patente     yearly business licence: D 6412 / C 442 when declared
 * Paying a declaration: D the liability accounts / C treasury.
 */

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const lastDay = (period) => new Date(Date.UTC(+period.slice(0, 4), +period.slice(5, 7), 0)).toISOString().slice(0, 10);
const nextMonth = (period, day) => {
  const d = new Date(Date.UTC(+period.slice(0, 4), +period.slice(5, 7), 1));
  return `${d.toISOString().slice(0, 7)}-${String(day).padStart(2, '0')}`;
};

/** Balances (debit − credit) of the accounts under `prefixes` at `to`, account by account */
async function balances(db, prefixes, to) {
  const like = prefixes.map((_, i) => `l.account_code LIKE $${i + 2}`).join(' OR ');
  const { rows } = await db.query(`
    SELECT l.account_code AS account, SUM(l.debit - l.credit)::float AS balance
    FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
    WHERE e.status = 'posted' AND e.entry_date <= $1 AND ${NOT_CARRIED} AND (${like})
    GROUP BY l.account_code HAVING SUM(l.debit - l.credit) <> 0 ORDER BY 1`, [to, ...prefixes.map((p) => `${p}%`)]);
  return rows;
}

const LIABILITIES = {
  withholding: { accounts: (s) => [s['account.withholding']], payee: 'tax' },
  payroll: { accounts: (s) => [s['account.payroll_tax'], s['account.payroll_other_tax']], payee: 'tax' },
  social: { accounts: (s) => [s['account.social']], payee: 'social' },
};

/** What the declaration of `kind` for `period` would contain (nothing is written) */
export async function computeDeclaration(kind, period, db = { query }) {
  const s = await getSettings(db);
  if (kind === 'patente') {
    if (!/^\d{4}$/.test(period ?? '')) throw new HttpError(400, 'The patente is yearly: period = YYYY');
    return { kind, period, due_date: `${period}-02-28`, base: 0, amount: 0, details: { manual: true } };
  }
  if (!MONTH.test(period ?? '')) throw new HttpError(400, 'period must be YYYY-MM');
  const to = lastDay(period);
  const due = nextMonth(period, int(s['tax.due_day']) || 15);
  if (kind === 'vat') {
    const collected = (await balances(db, ['443'], to)).map((r) => ({ account: r.account, amount: -r.balance })).filter((r) => r.amount > 0);
    const deductible = (await balances(db, ['445'], to)).map((r) => ({ account: r.account, amount: r.balance })).filter((r) => r.amount > 0);
    const credit = (await balances(db, [s['account.vat_credit']], to)).reduce((t, r) => t + r.balance, 0);
    const sum = (a) => a.reduce((t, r) => t + r.amount, 0);
    const net = sum(collected) - sum(deductible) - Math.max(0, credit);
    return { kind, period, due_date: due, base: sum(collected), amount: Math.max(0, net),
      details: { collected, deductible, credit_brought_forward: Math.max(0, credit), credit_carried_forward: Math.max(0, -net), vat_subject: s['tax.vat_subject'] === 'true' } };
  }
  const def = LIABILITIES[kind];
  if (!def) throw new HttpError(400, 'kind: vat, withholding, payroll, social or patente');
  // Liabilities declared for an earlier month but not paid yet are still in the balance: deduct them account by account
  const { rows: open } = await db.query(`SELECT details FROM accounting_tax_declarations WHERE kind = $1 AND status = 'declared' AND period < $2`, [kind, period]);
  const earlier = new Map();
  for (const o of open) for (const l of parseJson(o.details)?.lines ?? []) earlier.set(l.account, (earlier.get(l.account) ?? 0) + l.amount);
  const lines = (await balances(db, def.accounts(s), to))
    .map((r) => ({ account: r.account, amount: -r.balance - (earlier.get(r.account) ?? 0) })).filter((r) => r.amount > 0);
  const total = lines.reduce((t, r) => t + r.amount, 0);
  return { kind, period, due_date: due, base: total, amount: total, details: { lines, earlier_unpaid: [...earlier.values()].reduce((a, b) => a + b, 0) } };
}

export async function listDeclarations(q = {}) {
  const params = [];
  const where = [];
  if (q.kind) { params.push(q.kind); where.push(`d.kind = $${params.length}`); }
  if (q.year) { params.push(`${q.year}%`); where.push(`d.period LIKE $${params.length}`); }
  const { rows } = await query(`SELECT d.*, e.number AS entry_number, p.number AS payment_number FROM accounting_tax_declarations d
                                LEFT JOIN accounting_entries e ON e.id = d.entry_id LEFT JOIN accounting_entries p ON p.id = d.payment_entry_id
                                ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY d.period DESC, d.kind`, params);
  return rows.map((r) => ({ ...r, details: parseJson(r.details) }));
}

export async function getDeclaration(id, db = { query }) {
  const { rows: [d] } = await db.query('SELECT * FROM accounting_tax_declarations WHERE id = $1', [id]);
  if (!d) throw new HttpError(404, 'Declaration not found');
  return { ...d, details: parseJson(d.details) };
}

/** Records the declaration (VAT: posts the settlement; patente: posts the charge) */
export async function declare({ kind, period, amount, reference }, who) {
  const id = await tx(async (c) => {
    const s = await getSettings(c);
    const { rows: [dup] } = await c.query('SELECT id FROM accounting_tax_declarations WHERE kind = $1 AND period = $2', [kind, period]);
    if (dup) throw new HttpError(409, `The ${kind} declaration of ${period} already exists`);
    const d = await computeDeclaration(kind, period, c);
    if (kind === 'patente') {
      d.amount = int(amount);
      d.base = d.amount;
      if (!(d.amount > 0)) throw new HttpError(400, 'amount: the patente due (from the tax notice)');
    } else if (kind !== 'vat' && !d.amount) throw new HttpError(409, 'Nothing to declare for this period');
    const { rows: [row] } = await c.query(`INSERT INTO accounting_tax_declarations (kind, period, due_date, base, amount, details, reference, created_by)
                                           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [kind, period, d.due_date, d.base, d.amount, JSON.stringify(d.details), reference || null, who.name]);
    const source = { type: 'tax_declaration', id: row.id, amount: d.amount };
    let entryId = null;
    if (kind === 'vat') {
      const { collected, deductible, credit_brought_forward: used, credit_carried_forward: carried } = d.details;
      const lines = [
        ...collected.map((r) => ({ account: r.account, debit: r.amount })),
        ...deductible.map((r) => ({ account: r.account, credit: r.amount })),
        { account: s['account.vat_credit'], credit: used },
        d.amount ? { account: s['account.vat_due'], credit: d.amount } : { account: s['account.vat_credit'], debit: carried },
      ];
      // A nil return (déclaration néant) posts nothing
      if (lines.filter((l) => l.debit || l.credit).length >= 2) {
        entryId = await createEntry(c, { journal: 'OD', date: lastDay(period), label: `Déclaration TVA ${period}`, reference: reference || `TVA-${period}`, lines, source, user: who });
      }
    } else if (kind === 'patente') {
      entryId = await createEntry(c, { journal: 'OD', date: `${period}-01-01` > today() ? today() : `${period}-01-01`, label: `Patente ${period}`,
        reference: reference || `PATENTE-${period}`, lines: [{ account: s['account.patente'], debit: d.amount }, { account: s['account.other_taxes'], credit: d.amount }],
        source, user: who });
    }
    if (entryId) await c.query('UPDATE accounting_tax_declarations SET entry_id = $2 WHERE id = $1', [row.id, entryId]);
    // A VAT credit (nothing due) is settled by the declaration itself
    if (kind === 'vat' && !d.amount) await c.query(`UPDATE accounting_tax_declarations SET status = 'paid' WHERE id = $1`, [row.id]);
    await audit(c, who, 'tax.declare', 'tax_declaration', row.id, { kind, period, amount: d.amount });
    return row.id;
  });
  return getDeclaration(id);
}

/** Pays a declaration: D the liability accounts it covers / C treasury */
export async function payDeclaration(id, { method = 'bank_transfer', treasury_account, paid_at = today(), reference }, who) {
  if (!isDate(paid_at) || paid_at > today()) throw new HttpError(400, 'paid_at must be a date, not in the future');
  await tx(async (c) => {
    const s = await getSettings(c);
    const { rows: [d0] } = await c.query('SELECT * FROM accounting_tax_declarations WHERE id = $1 FOR UPDATE', [id]);
    if (!d0) throw new HttpError(404, 'Declaration not found');
    if (d0.status === 'paid') throw new HttpError(409, 'Already paid');
    const d = { ...d0, details: parseJson(d0.details) };
    let debits;
    if (d.kind === 'vat') debits = [{ account: s['account.vat_due'], debit: d.amount }];
    else if (d.kind === 'patente') debits = [{ account: s['account.other_taxes'], debit: d.amount }];
    else debits = (d.details.lines ?? []).map((l) => ({ account: l.account, debit: l.amount }));
    const t = await resolveTreasury(c, { account: treasury_account, method });
    const labels = { vat: 'TVA', withholding: 'Précompte', payroll: 'Impôts sur salaires', social: 'Cotisations sociales', patente: 'Patente', other: 'Impôt' };
    const entryId = await createEntry(c, { journal: t.journal_code, date: paid_at, label: `Paiement ${labels[d.kind]} ${d.period}`, reference: reference || d.reference || `${d.kind}-${d.period}`,
      lines: [...debits, { account: t.account_code, credit: d.amount }], source: { type: 'tax_payment', id: d.id, amount: d.amount }, user: who });
    await c.query(`UPDATE accounting_tax_declarations SET status = 'paid', payment_entry_id = $2 WHERE id = $1`, [d.id, entryId]);
    await audit(c, who, 'tax.pay', 'tax_declaration', d.id, { amount: d.amount, entry_id: entryId });
  });
  return getDeclaration(id);
}

/** Obligations of the last 12 months, with their status: nil, to_declare, late (not declared), declared, overdue (declared, unpaid), paid */
export async function taxCalendar() {
  const s = await getSettings();
  const now = today();
  const kinds = ['payroll', 'social', 'withholding', ...(s['tax.vat_subject'] === 'true' ? ['vat'] : [])];
  const { rows } = await query("SELECT id, kind, period, status, amount, due_date FROM accounting_tax_declarations WHERE period >= $1", [`${Number(now.slice(0, 4)) - 1}`]);
  const byKey = new Map(rows.map((r) => [`${r.kind}|${r.period}`, r]));
  const out = [];
  for (let i = 12; i >= 1; i -= 1) {
    const d = new Date(Date.UTC(+now.slice(0, 4), +now.slice(5, 7) - 1 - i, 1));
    const period = d.toISOString().slice(0, 7);
    const due = nextMonth(period, int(s['tax.due_day']) || 15);
    for (const kind of kinds) {
      const r = byKey.get(`${kind}|${period}`);
      // Not declared yet: what the books show (nothing = no return needed, except VAT which has a nil return)
      const amount = r ? r.amount : (await computeDeclaration(kind, period)).amount;
      const status = r ? (r.status === 'paid' ? 'paid' : due < now ? 'overdue' : 'declared')
        : !amount && kind !== 'vat' ? 'nil' : due < now ? 'late' : 'to_declare';
      out.push({ kind, period, due_date: due, status, amount, declaration_id: r?.id ?? null });
    }
  }
  const year = now.slice(0, 4);
  const p = byKey.get(`patente|${year}`);
  out.push({ kind: 'patente', period: year, due_date: `${year}-02-28`, status: p ? (p.status === 'paid' ? 'paid' : 'declared') : now > `${year}-02-28` ? 'late' : 'to_declare', amount: p?.amount ?? null, declaration_id: p?.id ?? null });
  return out;
}
