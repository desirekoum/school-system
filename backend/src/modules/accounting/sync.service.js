import { query } from '../../db/pool.js';
import { on } from '../../events/bus.js';
import { HttpError } from '../../middleware/errors.js';
import { state } from './state.js';
import { createEntry, getSettings, lockBooks, thirdParty, today, tx, SCHOOL_TZ, SYSTEM } from './engine.js';

/**
 * Rules engine: business events → journal entries.
 * The school screens (payments, sales, expenses, registrations) never write accounting; each SOURCE below says
 * which lines its documents *should* have in the books ("target"). syncSource() compares that target with what is
 * already posted for the document and posts only the difference:
 *   new payment          → D 5711 Caisse / C 4111 Élève
 *   payment voided       → the opposite entry (contre-passation), dated the day of the void
 *   tuition fee changed  → an adjusting entry for the difference
 * It is idempotent (running it twice posts nothing the second time), so the same code serves the live events
 * (inside the payment's own transaction) and the catch-up sync of history (POST /accounting/sync).
 */

const METHOD_JOURNAL = { cash: 'CA', mobile_money: 'MM', bank_transfer: 'BQ', cheque: 'BQ' };
const treasury = (s, method) => s[`account.${method}`] ?? s['account.cash'];
const day = (ts) => (ts ? new Intl.DateTimeFormat('en-CA', { timeZone: SCHOOL_TZ }).format(new Date(ts)) : today());
const name = (r) => `${r.last_name} ${r.first_name}`;

export const SOURCES = {
  // Tuition billed when the student registers: D 4111 student (net fee) + D 706900 discounts / C 706110 tuition (gross)
  registration: {
    async load(c, id) {
      const { rows: [r] } = await c.query(`
        SELECT r.id, r.student_id, r.tuition_fee, r.status, r.academic_year, r.registered_at,
               c.name AS class_name, s.first_name, s.last_name, s.matricule,
               (SELECT COALESCE(SUM(d.amount), 0)::int FROM accounting_discounts d WHERE d.registration_id = r.id) AS discount
        FROM registrations r JOIN classes c ON c.id = r.class_id JOIN students s ON s.id = r.student_id
        WHERE r.id = $1`, [id]);
      return r;
    },
    amount: (r) => (r.status === 'cancelled' ? 0 : r.tuition_fee),
    async target(c, r, s) {
      if (r.status === 'cancelled' || r.tuition_fee + r.discount === 0) return [];
      const tp = await thirdParty(c, 'student', r.student_id);
      return [
        { account: s['account.students'], third_party_id: tp, amount: r.tuition_fee, due_date: day(r.registered_at) },
        { account: s['account.discounts'], amount: r.discount },
        { account: s['account.tuition'], amount: -(r.tuition_fee + r.discount) },
      ];
    },
    journal: () => 'VT',
    date: (r) => day(r.registered_at),
    label: (r) => `Scolarité ${r.academic_year} — ${name(r)} (${r.class_name})`,
    reference: (r) => r.matricule,
    pendingSql: `
      SELECT r.id FROM registrations r
      LEFT JOIN (SELECT source_id, SUM(source_amount) AS amount FROM accounting_entries WHERE source_type = 'registration' GROUP BY source_id) p
        ON p.source_id = r.id
      WHERE r.registered_at >= $1 AND (CASE WHEN r.status = 'cancelled' THEN 0 ELSE r.tuition_fee END) <> COALESCE(p.amount, 0)`,
    table: 'registrations',
  },

  // Tuition payment: D treasury (cash, Mobile Money, bank) / C 4111 student
  payment: {
    async load(c, id) {
      const { rows: [p] } = await c.query(`
        SELECT p.*, r.student_id, s.first_name, s.last_name, s.matricule
        FROM payments p JOIN registrations r ON r.id = p.registration_id JOIN students s ON s.id = r.student_id
        WHERE p.id = $1`, [id]);
      return p;
    },
    amount: (p) => (p.voided_at ? 0 : p.amount),
    async target(c, p, s) {
      if (p.voided_at) return [];
      const tp = await thirdParty(c, 'student', p.student_id);
      return [
        { account: treasury(s, p.method), amount: p.amount, label: p.reference ? `Réf. ${p.reference}` : null },
        { account: s['account.students'], third_party_id: tp, amount: -p.amount },
      ];
    },
    journal: (p) => METHOD_JOURNAL[p.method] ?? 'CA',
    date: (p) => String(p.paid_at).slice(0, 10),
    adjustDate: (p) => (p.voided_at ? day(p.voided_at) : today()),
    label: (p) => `Règlement scolarité ${p.receipt_number} — ${name(p)}`,
    reference: (p) => p.receipt_number,
    pendingSql: `
      SELECT x.id FROM payments x
      LEFT JOIN (SELECT source_id, SUM(source_amount) AS amount FROM accounting_entries WHERE source_type = 'payment' GROUP BY source_id) p
        ON p.source_id = x.id
      WHERE x.paid_at >= $1 AND (CASE WHEN x.voided_at IS NULL THEN x.amount ELSE 0 END) <> COALESCE(p.amount, 0)`,
    table: 'payments',
  },

  // Shop sale: D treasury / C 701x (goods) or 706x (services), by item category
  sale: {
    async load(c, id) {
      const { rows: [sale] } = await c.query(`
        SELECT s.*, st.total, COALESCE(stu.last_name || ' ' || stu.first_name, s.buyer_name) AS buyer
        FROM sales s JOIN sale_totals st ON st.sale_id = s.id LEFT JOIN students stu ON stu.id = s.student_id
        WHERE s.id = $1`, [id]);
      if (!sale) return null;
      const { rows } = await c.query(`
        SELECT i.category, SUM(si.amount)::int AS amount FROM sale_items si JOIN items i ON i.id = si.item_id
        WHERE si.sale_id = $1 GROUP BY i.category`, [id]);
      return { ...sale, byCategory: rows };
    },
    amount: (x) => (x.voided_at ? 0 : x.total),
    async target(c, x, s) {
      if (x.voided_at || !x.total) return [];
      return [
        { account: treasury(s, x.method), amount: x.total },
        ...x.byCategory.map((r) => ({ account: s[`sale.${r.category}`] ?? s['sale.other'], amount: -r.amount })),
      ];
    },
    journal: (x) => METHOD_JOURNAL[x.method] ?? 'CA',
    date: (x) => String(x.sold_at).slice(0, 10),
    adjustDate: (x) => (x.voided_at ? day(x.voided_at) : today()),
    label: (x) => `Vente ${x.receipt_number} — ${x.buyer ?? ''}`.trim(),
    reference: (x) => x.receipt_number,
    pendingSql: `
      SELECT x.id FROM sales x JOIN sale_totals st ON st.sale_id = x.id
      LEFT JOIN (SELECT source_id, SUM(source_amount) AS amount FROM accounting_entries WHERE source_type = 'sale' GROUP BY source_id) p
        ON p.source_id = x.id
      WHERE x.sold_at >= $1 AND (CASE WHEN x.voided_at IS NULL THEN st.total ELSE 0 END) <> COALESCE(p.amount, 0)`,
    table: 'sales',
  },

  // Expense paid on the spot: D expense (or fixed asset) account by category / C treasury
  expense: {
    async load(c, id) {
      const { rows: [e] } = await c.query('SELECT * FROM expenses WHERE id = $1', [id]);
      return e;
    },
    amount: (e) => (e.voided_at ? 0 : e.amount),
    async target(c, e, s) {
      if (e.voided_at) return [];
      return [
        { account: s[`expense.${e.category}`] ?? s['expense.other'], amount: e.amount, label: e.supplier || null },
        { account: treasury(s, e.method), amount: -e.amount },
      ];
    },
    journal: (e) => METHOD_JOURNAL[e.method] ?? 'CA',
    date: (e) => String(e.spent_at).slice(0, 10),
    adjustDate: (e) => (e.voided_at ? day(e.voided_at) : today()),
    label: (e) => `Dépense ${e.voucher_number} — ${e.description}`,
    reference: (e) => e.voucher_number,
    pendingSql: `
      SELECT x.id FROM expenses x
      LEFT JOIN (SELECT source_id, SUM(source_amount) AS amount FROM accounting_entries WHERE source_type = 'expense' GROUP BY source_id) p
        ON p.source_id = x.id
      WHERE x.spent_at >= $1 AND (CASE WHEN x.voided_at IS NULL THEN x.amount ELSE 0 END) <> COALESCE(p.amount, 0)`,
    table: 'expenses',
  },
};

const keyOf = (account, third) => `${account}|${third ?? ''}`;

/**
 * Brings the books in line with one business document. Returns the new entry id, or null when nothing changed.
 * Runs inside the caller's transaction.
 */
export async function syncSource(c, type, id) {
  const def = SOURCES[type];
  if (!def) throw new HttpError(400, `Unknown source ${type}`);
  await lockBooks(c);
  const s = await getSettings(c);
  const row = await def.load(c, id);
  const target = row ? await def.target(c, row, s) : [];

  // Sequential on purpose: one transaction = one connection, one query at a time
  const { rows: posted } = await c.query(`
    SELECT l.account_code, l.third_party_id, SUM(l.debit - l.credit)::int AS amount
    FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
    WHERE e.source_type = $1 AND e.source_id = $2 GROUP BY l.account_code, l.third_party_id`, [type, id]);
  const { rows: [meta] } = await c.query(`
    SELECT count(*)::int AS n, COALESCE(SUM(source_amount), 0)::int AS amount, MIN(journal_code) AS journal
    FROM accounting_entries WHERE source_type = $1 AND source_id = $2`, [type, id]);

  const diff = new Map();
  for (const t of target) {
    if (!t.amount) continue;
    const k = keyOf(t.account, t.third_party_id);
    const cur = diff.get(k) ?? { ...t, amount: 0 };
    cur.amount += t.amount;
    diff.set(k, cur);
  }
  for (const p of posted) {
    const k = keyOf(p.account_code, p.third_party_id);
    const cur = diff.get(k) ?? { account: p.account_code, third_party_id: p.third_party_id, amount: 0 };
    cur.amount -= p.amount;
    diff.set(k, cur);
  }
  const lines = [...diff.values()].filter((l) => l.amount !== 0).map((l) => ({
    account: l.account, third_party_id: l.third_party_id ?? null, label: l.label ?? null, due_date: l.due_date ?? null,
    debit: l.amount > 0 ? l.amount : 0, credit: l.amount < 0 ? -l.amount : 0,
  }));
  if (!lines.length) return null;

  const first = meta.n === 0;
  const amount = row ? def.amount(row) : 0;
  const what = row ? def.label(row) : `${type} n° ${id} (supprimé)`;
  const label = first ? what : `${amount === 0 ? 'Annulation' : 'Régularisation'} — ${what}`;
  return createEntry(c, {
    journal: row ? def.journal(row) : meta.journal,
    date: first ? def.date(row) : (row && def.adjustDate ? def.adjustDate(row) : today()),
    label, reference: row ? def.reference(row) : null, lines,
    source: { type, id: Number(id), amount: amount - meta.amount }, user: SYSTEM,
  });
}

/** Ids of the documents whose books are not up to date (set-based, cheap enough to run before each report) */
async function pending(type, start) {
  const def = SOURCES[type];
  const { rows } = await query(def.pendingSql, [start]);
  // Deleted documents (a registration without payment can be deleted) still have entries to reverse
  const { rows: gone } = await query(`
    SELECT p.source_id AS id FROM (SELECT source_id, SUM(source_amount) AS amount FROM accounting_entries WHERE source_type = $1 GROUP BY source_id) p
    LEFT JOIN ${def.table} x ON x.id = p.source_id
    WHERE x.id IS NULL AND p.amount <> 0`, [type]);
  return [...new Set([...rows, ...gone].map((r) => r.id))];
}

let running = null;
/**
 * Catch-up sync of every source (history, imports, populate, changes made outside the services).
 * Small transactions of 200 documents, so the posting lock is never held for long.
 */
export function syncAll() {
  // One sync at a time per process; concurrent callers wait for the running one
  running ??= (async () => {
    try {
      const s = await getSettings();
      const start = s['accounting.start_date'] || '1900-01-01';
      const counts = {};
      for (const type of Object.keys(SOURCES)) {
        const ids = await pending(type, start);
        counts[type] = 0;
        for (let i = 0; i < ids.length; i += 200) {
          const chunk = ids.slice(i, i + 200);
          counts[type] += await tx(async (c) => {
            let n = 0;
            for (const id of chunk) if (await syncSource(c, type, id)) n++;
            return n;
          });
        }
      }
      await query('UPDATE accounting_state SET last_sync_at = now() WHERE id = 1');
      return counts;
    } finally {
      running = null;
    }
  })();
  return running;
}

/** What syncAll would do, without doing it */
export async function syncStatus() {
  const s = await getSettings();
  const start = s['accounting.start_date'] || '1900-01-01';
  const out = {};
  for (const type of Object.keys(SOURCES)) out[type] = (await pending(type, start)).length;
  const { rows: [st] } = await query('SELECT last_sync_at FROM accounting_state WHERE id = 1');
  return { pending: out, total: Object.values(out).reduce((a, b) => a + b, 0), last_sync_at: st?.last_sync_at ?? null };
}

/** Discounts lower the fee; a class fee reset (new class fee) gives back the full fee: take the discounts off again */
async function reapplyDiscounts(c, { id }) {
  const { rows: [d] } = await c.query('SELECT COALESCE(SUM(amount), 0)::int AS amount FROM accounting_discounts WHERE registration_id = $1', [id]);
  if (d.amount) await c.query('UPDATE registrations SET tuition_fee = GREATEST(0, tuition_fee - $2) WHERE id = $1', [id, d.amount]);
}

/** Subscribes the rules engine to the events of the other modules (called once at start-up) */
// Until the tables are ready the events are skipped: the start-up sync catches up later
export function registerEventHandlers() {
  const when = (fn) => (c, payload) => (state.ready ? fn(c, payload) : null);
  on('registration.fee_reset', when(reapplyDiscounts));
  on('registration.changed', when((c, { id }) => syncSource(c, 'registration', id)));
  on('payment.changed', when((c, { id }) => syncSource(c, 'payment', id)));
  on('sale.changed', when((c, { id }) => syncSource(c, 'sale', id)));
  on('expense.changed', when((c, { id }) => syncSource(c, 'expense', id)));
}
