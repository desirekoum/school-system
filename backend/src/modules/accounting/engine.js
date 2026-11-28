import crypto from 'node:crypto';
import { pool, query, valuesList } from '../../db/pool.js';
import { HttpError } from '../../middleware/errors.js';
import { DEFAULT_SETTINGS } from './chart.js';

/**
 * Posting engine: the only code that writes journal entries.
 *  - double entry: an entry has 2+ lines, each a debit OR a credit, and total debit = total credit
 *  - posting gives the entry its number (VT-2026-000123, continuous per journal and fiscal year) and chains it:
 *    hash = SHA-256(previous hash + entry content). Changing any posted entry afterwards breaks the chain,
 *    which /accounting/audit/verify detects (tamper evidence, on top of the database triggers).
 *  - posting is serialized by a lock on the single accounting_state row (SELECT … FOR UPDATE), so numbers
 *    and the chain never fork when two cashiers record a payment at the same time.
 */

export const SCHOOL_TZ = process.env.SCHOOL_TZ || 'Africa/Douala';
/** Today's date in the school's time zone, 'YYYY-MM-DD' */
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: SCHOOL_TZ }).format(new Date());
export const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d ?? '')) && !Number.isNaN(Date.parse(d));
export const int = (n) => (n === null || n === undefined || n === '' ? 0 : Math.round(Number(n)));
export const pad = (n, w = 6) => String(n).padStart(w, '0');
export const parseJson = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

/** Runs fn(client) in a transaction */
export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// ---------- Settings (account mapping) ----------

let settingsCache = null;
let settingsAt = 0;
export async function getSettings(db = { query }, { fresh = false } = {}) {
  if (!fresh && settingsCache && Date.now() - settingsAt < 30_000) return settingsCache;
  const { rows } = await db.query('SELECT name, value FROM accounting_settings');
  settingsCache = { ...DEFAULT_SETTINGS, ...Object.fromEntries(rows.map((r) => [r.name, r.value])) };
  settingsAt = Date.now();
  return settingsCache;
}
export const invalidateSettings = () => { settingsCache = null; };
export const flag = (s, key) => String(s[key]) === 'true';

// ---------- Locks, counters, fiscal years ----------

/** The posting lock: held until the transaction ends */
export async function lockBooks(c) {
  const { rows: [s] } = await c.query('SELECT * FROM accounting_state WHERE id = 1 FOR UPDATE');
  if (!s) throw new HttpError(503, 'Accounting is not set up: run npm run migrate');
  return s;
}

export async function nextCounter(c, name) {
  await c.query('INSERT INTO accounting_counters (name, value) VALUES ($1, 0) ON CONFLICT DO NOTHING', [name]);
  await c.query('UPDATE accounting_counters SET value = value + 1 WHERE name = $1', [name]);
  const { rows: [r] } = await c.query('SELECT value FROM accounting_counters WHERE name = $1', [name]);
  return r.value;
}

/** Document numbers: FAC-2026-000012, FF-2026-000003… */
export async function docNumber(c, prefix, date = today()) {
  const year = String(date).slice(0, 4);
  return `${prefix}-${year}-${pad(await nextCounter(c, `${prefix}-${year}`))}`;
}

/** Fiscal year containing `date`; a missing calendar year is created (open) on first use. */
export async function fiscalYearFor(c, date, { create = true } = {}) {
  const find = async () => (await c.query(
    'SELECT * FROM accounting_fiscal_years WHERE start_date <= $1 AND end_date >= $1', [date])).rows[0];
  let fy = await find();
  if (fy || !create) return fy ?? null;
  const y = date.slice(0, 4);
  const { rowCount: overlap } = await c.query(
    'SELECT 1 FROM accounting_fiscal_years WHERE start_date <= $2 AND end_date >= $1', [`${y}-01-01`, `${y}-12-31`]);
  if (overlap) throw new HttpError(409, `No fiscal year covers ${date}: create it on the Closing page`);
  await c.query('INSERT INTO accounting_fiscal_years (code, start_date, end_date) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
    [y, `${y}-01-01`, `${y}-12-31`]);
  fy = await find();
  return fy;
}

export async function isLocked(c, date) {
  const { rowCount } = await c.query('SELECT 1 FROM accounting_period_locks WHERE period = $1', [date.slice(0, 7)]);
  return rowCount > 0;
}

/**
 * Date an entry is posted at. Its own date when that period is open; otherwise (closed year, locked month)
 * an automatic entry moves to today, and a manual one (strict) is refused.
 */
export async function postingDate(c, date, { strict = false } = {}) {
  const open = async (d) => {
    const fy = await fiscalYearFor(c, d);
    return fy.status === 'open' && !(await isLocked(c, d)) ? fy : null;
  };
  let fy = await open(date);
  if (fy) return { date, fy };
  if (strict) throw new HttpError(409, `The period of ${date} is closed or locked: no entry can be dated in it`);
  const now = today();
  if (now !== date && (fy = await open(now))) return { date: now, fy };
  throw new HttpError(409, `The current period (${now.slice(0, 7)}) is locked: unlock it to record this operation`);
}

// ---------- Third parties (sub-ledgers) ----------

const THIRD = {
  student: { col: 'student_id', sql: "SELECT 'C-' || matricule AS code, last_name || ' ' || first_name AS name, '4111' AS account FROM students WHERE id = $1" },
  supplier: { col: 'supplier_id', sql: "SELECT 'F-' || code AS code, name, account_code AS account FROM accounting_suppliers WHERE id = $1" },
  employee: { col: 'employee_id', sql: "SELECT 'P-' || matricule AS code, last_name || ' ' || first_name AS name, '422' AS account FROM accounting_employees WHERE id = $1" },
};

/** Sub-ledger account of a student, supplier or employee (created on first use) */
export async function thirdParty(c, kind, refId) {
  const def = THIRD[kind];
  const find = async () => (await c.query(`SELECT id FROM accounting_third_parties WHERE ${def.col} = $1`, [refId])).rows[0]?.id;
  const found = await find();
  if (found) return found;
  const { rows: [src] } = await c.query(def.sql, [refId]);
  if (!src) throw new HttpError(404, `${kind} ${refId} not found`);
  await c.query(`INSERT INTO accounting_third_parties (kind, code, name, account_code, ${def.col})
                 VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`, [kind, src.code, src.name, src.account, refId]);
  return find();
}

// ---------- Entries ----------

function normalizeLines(lines) {
  if (!Array.isArray(lines)) throw new HttpError(400, 'lines must be a list');
  const out = [];
  for (const [i, l] of lines.entries()) {
    const debit = int(l.debit);
    const credit = int(l.credit);
    if (!debit && !credit) continue;
    if (debit < 0 || credit < 0 || (debit && credit)) throw new HttpError(400, `Line ${i + 1}: a line is either a debit or a credit, in positive FCFA`);
    if (!l.account) throw new HttpError(400, `Line ${i + 1}: account missing`);
    if (l.due_date && !isDate(l.due_date)) throw new HttpError(400, `Line ${i + 1}: due_date must be YYYY-MM-DD`);
    out.push({
      account: String(l.account), debit, credit, third_party_id: l.third_party_id || null, label: l.label || null,
      due_date: l.due_date || null, currency: l.currency || null, currency_amount: l.currency_amount ?? null,
    });
  }
  if (out.length < 2) throw new HttpError(400, 'An entry needs at least two lines (double entry)');
  const debit = out.reduce((s, l) => s + l.debit, 0);
  const credit = out.reduce((s, l) => s + l.credit, 0);
  if (debit !== credit) throw new HttpError(400, `Unbalanced entry: debit ${debit} ≠ credit ${credit} FCFA`);
  return { lines: out, total: debit };
}

async function checkAccounts(c, lines) {
  const codes = [...new Set(lines.map((l) => l.account))];
  const { rows } = await c.query('SELECT code, is_active, third_party_kind FROM accounting_accounts WHERE code = ANY($1)', [codes]);
  const byCode = new Map(rows.map((r) => [r.code, r]));
  for (const l of lines) {
    const a = byCode.get(l.account);
    if (!a) throw new HttpError(400, `Unknown account ${l.account}`);
    if (!a.is_active) throw new HttpError(400, `Account ${l.account} is deactivated`);
    if (a.third_party_kind && !l.third_party_id) throw new HttpError(400, `Account ${l.account} needs a third party (${a.third_party_kind}) on the line`);
  }
}

/**
 * Creates an entry (posted by default). Returns its id.
 * source = { type, id, amount } links it to the business event it accounts for.
 */
export async function createEntry(c, { journal, date, label, reference, lines, source, user, post = true, strict = false, reversalOf = null }) {
  const { lines: clean, total } = normalizeLines(lines);
  if (!label?.trim()) throw new HttpError(400, 'An entry needs a label');
  if (date && !isDate(date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
  await checkAccounts(c, clean);
  await lockBooks(c);
  const at = await postingDate(c, date || today(), { strict });
  const { rows: [e] } = await c.query(`
    INSERT INTO accounting_entries (journal_code, fiscal_year_id, entry_date, label, reference, total, source_type, source_id, source_amount, reversal_of, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [journal, at.fy.id, at.date, label.trim().slice(0, 500), reference || null, total, source?.type ?? null, source?.id ?? null,
      source?.amount ?? 0, reversalOf, user?.name ?? 'system']);
  const v = valuesList(clean.map((l, i) => [e.id, i + 1, l.account, l.third_party_id, l.label, l.debit, l.credit, l.due_date, l.currency, l.currency_amount]), 0);
  await c.query(`INSERT INTO accounting_lines (entry_id, line_no, account_code, third_party_id, label, debit, credit, due_date, currency, currency_amount)
                 VALUES ${v.sql}`, v.params);
  if (post) await postEntry(c, e.id, user, { system: !user || user.system });
  return e.id;
}

const canonical = (seq, e, lines) => JSON.stringify([seq, e.number, e.journal_code, String(e.entry_date).slice(0, 10), e.label, e.reference ?? '',
  lines.map((l) => [l.account_code, l.third_party_id ?? null, Number(l.debit), Number(l.credit)])]);
export const hashOf = (prev, seq, e, lines) => crypto.createHash('sha256').update(`${prev ?? ''}|${canonical(seq, e, lines)}`).digest('hex');

/** Draft → posted: number, chain hash, then immutable. */
export async function postEntry(c, id, user, { system = false } = {}) {
  const state = await lockBooks(c);
  const { rows: [e] } = await c.query('SELECT * FROM accounting_entries WHERE id = $1 FOR UPDATE', [id]);
  if (!e) throw new HttpError(404, 'Entry not found');
  if (e.status === 'posted') throw new HttpError(409, `Entry ${e.number} is already posted`);
  const { rows: lines } = await c.query('SELECT * FROM accounting_lines WHERE entry_id = $1 ORDER BY line_no', [id]);
  const debit = lines.reduce((s, l) => s + l.debit, 0);
  const credit = lines.reduce((s, l) => s + l.credit, 0);
  if (lines.length < 2 || debit !== credit) throw new HttpError(409, 'The entry is not balanced');
  if (!system && user?.role !== 'admin' && flag(await getSettings(c), 'accounting.four_eyes') && e.created_by === user?.name) {
    throw new HttpError(403, 'Four-eyes rule: an entry must be posted by someone other than the person who prepared it');
  }
  const { fy } = await postingDate(c, String(e.entry_date).slice(0, 10), { strict: true });
  const number = `${e.journal_code}-${fy.code}-${pad(await nextCounter(c, `${e.journal_code}-${fy.code}`))}`;
  const seq = state.posted_seq + 1;
  const hash = hashOf(state.last_hash, seq, { ...e, number }, lines);
  await c.query(`UPDATE accounting_entries SET status = 'posted', number = $2, fiscal_year_id = $3, posted_seq = $4, hash = $5,
                 posted_by = $6, posted_at = now() WHERE id = $1`, [id, number, fy.id, seq, hash, user?.name ?? 'system']);
  await c.query('UPDATE accounting_state SET posted_seq = $1, last_hash = $2 WHERE id = 1', [seq, hash]);
  return number;
}

/**
 * Contre-passation: a new entry with debits and credits swapped, linked both ways.
 * Entries generated from a business event (payment, sale…) are corrected at the source instead (void the payment).
 */
export async function reverseEntry(c, id, { date, user, allowSource = false } = {}) {
  const { rows: [e] } = await c.query('SELECT * FROM accounting_entries WHERE id = $1 FOR UPDATE', [id]);
  if (!e) throw new HttpError(404, 'Entry not found');
  if (e.status !== 'posted') throw new HttpError(409, 'Only a posted entry is reversed; a draft is simply deleted');
  if (e.reversed_by) throw new HttpError(409, 'This entry is already reversed');
  if (e.reversal_of) throw new HttpError(409, 'This entry is itself a reversal');
  if (e.source_type && !allowSource) throw new HttpError(409, `This entry comes from a ${e.source_type}: correct it there (void or cancel it) and the books follow`);
  const { rows: lines } = await c.query('SELECT * FROM accounting_lines WHERE entry_id = $1 ORDER BY line_no', [id]);
  const newId = await createEntry(c, {
    journal: e.journal_code, date: date || today(), label: `Contre-passation ${e.number} — ${e.label}`, reference: e.number,
    lines: lines.map((l) => ({ account: l.account_code, third_party_id: l.third_party_id, label: l.label, debit: l.credit, credit: l.debit, due_date: l.due_date })),
    source: e.source_type ? { type: e.source_type, id: e.source_id, amount: -e.source_amount } : null,
    user, reversalOf: e.id,
  });
  await c.query('UPDATE accounting_entries SET reversed_by = $2 WHERE id = $1', [id, newId]);
  return newId;
}

/** Entry with its lines, account labels and third parties */
export async function getEntry(id, db = { query }) {
  const { rows: [e] } = await db.query(`
    SELECT e.*, j.label AS journal_label, fy.code AS fiscal_year,
           r.number AS reversal_of_number, rb.number AS reversed_by_number
    FROM accounting_entries e
    JOIN accounting_journals j ON j.code = e.journal_code
    JOIN accounting_fiscal_years fy ON fy.id = e.fiscal_year_id
    LEFT JOIN accounting_entries r ON r.id = e.reversal_of
    LEFT JOIN accounting_entries rb ON rb.id = e.reversed_by
    WHERE e.id = $1`, [id]);
  if (!e) throw new HttpError(404, 'Entry not found');
  const { rows: lines } = await db.query(`
    SELECT l.*, a.label AS account_label, a.label_en AS account_label_en, t.code AS third_party_code, t.name AS third_party_name
    FROM accounting_lines l
    JOIN accounting_accounts a ON a.code = l.account_code
    LEFT JOIN accounting_third_parties t ON t.id = l.third_party_id
    WHERE l.entry_id = $1 ORDER BY l.line_no`, [id]);
  return { ...e, lines };
}

// ---------- Audit trail ----------

/** actor = { id, name, ip } from the request (see actor() in the routes) */
export async function audit(db, actor, action, entity, entityId, details = null) {
  await db.query(`INSERT INTO accounting_audit_log (user_id, user_name, action, entity, entity_id, details, ip)
                  VALUES ($1, $2, $3, $4, $5, $6, $7)`,
  [actor?.id ?? null, actor?.name ?? 'system', action, entity, entityId ?? null, details ? JSON.stringify(details) : null, actor?.ip ?? null]);
}

export const actor = (req) => ({ id: req.user?.id, name: req.user?.full_name, role: req.user?.role, ip: req.ip });
export const SYSTEM = { name: 'system', system: true };
