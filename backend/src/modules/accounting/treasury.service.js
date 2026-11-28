import { query } from '../../db/pool.js';
import { HttpError } from '../../middleware/errors.js';
import { audit, createEntry, getSettings, int, isDate, lockBooks, parseJson, today, tx } from './engine.js';
import { balanceOf, NOT_CARRIED } from './ledger.service.js';

/**
 * Treasury: cash registers, bank accounts and Mobile Money wallets (MTN MoMo, Orange Money, Airtel Money).
 * Each one is a class-5 account with its own journal kind (CA, BQ, MM).
 */

export const METHOD_KIND = { cash: 'cash', mobile_money: 'mobile_money', bank_transfer: 'bank', cheque: 'bank' };
const PARENT = { cash: '571', bank: '521', mobile_money: '552' };
const JOURNAL = { cash: 'CA', bank: 'BQ', mobile_money: 'MM' };

/**
 * The treasury account money goes in or out of: an explicit account code, or the default one of the payment method.
 * Returns { account_code, journal_code, name }.
 */
export async function resolveTreasury(db, { account, method = 'cash' }) {
  const s = await getSettings(db);
  const code = account || s[`account.${method}`] || s['account.cash'];
  const { rows: [t] } = await db.query('SELECT * FROM accounting_treasury_accounts WHERE account_code = $1', [code]);
  if (t) {
    if (!t.is_active) throw new HttpError(400, `${t.name} is deactivated`);
    return t;
  }
  if (!/^5/.test(code)) throw new HttpError(400, `${code} is not a treasury account (class 5)`);
  return { account_code: code, journal_code: JOURNAL[METHOD_KIND[method]] ?? 'CA', name: code };
}

export async function listAccounts() {
  const { rows } = await query(`
    SELECT ta.*, a.label AS account_label, COALESCE(b.balance, 0)::float AS balance, b.last_move,
           (SELECT cs.id FROM accounting_cash_sessions cs WHERE cs.treasury_account_id = ta.id AND cs.status = 'open') AS open_session_id,
           (SELECT max(bs.statement_date) FROM accounting_bank_statements bs WHERE bs.treasury_account_id = ta.id) AS last_statement
    FROM accounting_treasury_accounts ta JOIN accounting_accounts a ON a.code = ta.account_code
    LEFT JOIN (SELECT l.account_code, SUM(l.debit - l.credit) AS balance, max(e.entry_date) AS last_move FROM accounting_lines l
               JOIN accounting_entries e ON e.id = l.entry_id WHERE e.status = 'posted' AND ${NOT_CARRIED} GROUP BY l.account_code) b
      ON b.account_code = ta.account_code
    ORDER BY ta.kind, ta.name`);
  return rows;
}

/** New bank / Mobile Money / cash account; without an account number, the next free sub-account is created (5213, 5525…) */
export async function createAccount(body, who) {
  const { kind, name, operator, number, currency = 'XAF' } = body;
  if (!PARENT[kind]) throw new HttpError(400, 'kind must be cash, bank or mobile_money');
  if (!name?.trim()) throw new HttpError(400, 'Missing: name');
  return tx(async (c) => {
    let code = body.account_code;
    if (!code) {
      const { rows } = await c.query('SELECT code FROM accounting_accounts WHERE code LIKE $1 AND length(code) = 4 ORDER BY code', [`${PARENT[kind]}%`]);
      const used = new Set(rows.map((r) => r.code));
      for (let i = 1; i <= 9 && !code; i++) if (!used.has(`${PARENT[kind]}${i}`)) code = `${PARENT[kind]}${i}`;
      if (!code) throw new HttpError(409, `No free sub-account left under ${PARENT[kind]}: give an account number`);
    }
    if (!code.startsWith('5')) throw new HttpError(400, 'A treasury account is in class 5');
    await c.query(`INSERT INTO accounting_accounts (code, label, class, is_custom) VALUES ($1, $2, 5, true) ON CONFLICT DO NOTHING`, [code, name.trim()]);
    const { rows: [t] } = await c.query(`INSERT INTO accounting_treasury_accounts (kind, name, account_code, journal_code, operator, number, currency)
                                         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [kind, name.trim(), code, JOURNAL[kind], operator || null, number || null, currency]);
    await audit(c, who, 'treasury.create', 'treasury_account', t.id, { kind, name, code });
    return t;
  });
}

export async function updateAccount(id, { name, operator, number, is_active }, who) {
  const { rows: [t] } = await query(`UPDATE accounting_treasury_accounts SET name = COALESCE($2, name), operator = COALESCE($3, operator),
                                     number = COALESCE($4, number), is_active = COALESCE($5, is_active) WHERE id = $1 RETURNING *`,
  [id, name?.trim() || null, operator ?? null, number ?? null, typeof is_active === 'boolean' ? is_active : null]);
  if (!t) throw new HttpError(404, 'Treasury account not found');
  await audit({ query }, who, 'treasury.update', 'treasury_account', t.id, { name, operator, number, is_active });
  return t;
}

/** Virement interne (bank → cash, MoMo → bank…): through 585 "Virements de fonds", one entry in each journal */
export async function transfer({ from_account, to_account, amount, date = today(), reference, label }, who) {
  amount = int(amount);
  if (!(amount > 0)) throw new HttpError(400, 'amount must be positive');
  if (!isDate(date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
  if (from_account === to_account) throw new HttpError(400, 'Choose two different accounts');
  return tx(async (c) => {
    const s = await getSettings(c);
    const from = await resolveTreasury(c, { account: from_account });
    const to = await resolveTreasury(c, { account: to_account });
    const text = label?.trim() || `Virement ${from.name} → ${to.name}`;
    const out = await createEntry(c, { journal: from.journal_code, date, label: text, reference, user: who, source: { type: 'transfer', id: null },
      lines: [{ account: s['account.transfers'], debit: amount }, { account: from.account_code, credit: amount }] });
    const inn = await createEntry(c, { journal: to.journal_code, date, label: text, reference, user: who, source: { type: 'transfer', id: null },
      lines: [{ account: to.account_code, debit: amount }, { account: s['account.transfers'], credit: amount }] });
    await audit(c, who, 'treasury.transfer', 'entry', out, { from: from.account_code, to: to.account_code, amount, entries: [out, inn] });
    return { entries: [out, inn] };
  });
}

// ---------- Cash register sessions (brouillard de caisse) ----------

export const DENOMINATIONS = [10000, 5000, 2000, 1000, 500, 100, 50, 25, 10, 5, 1]; // FCFA notes and coins

export async function listSessions(q) {
  const { rows } = await query(`
    SELECT cs.*, ta.name AS register, ta.account_code FROM accounting_cash_sessions cs
    JOIN accounting_treasury_accounts ta ON ta.id = cs.treasury_account_id
    WHERE ($1::int IS NULL OR cs.treasury_account_id = $1::int)
    ORDER BY cs.opened_at DESC LIMIT 100`, [q.treasury_account_id || null]);
  return rows.map((r) => ({ ...r, denominations: parseJson(r.denominations) }));
}

export async function openSession({ treasury_account_id }, who) {
  return tx(async (c) => {
    const { rows: [t] } = await c.query("SELECT * FROM accounting_treasury_accounts WHERE id = $1 AND kind = 'cash' FOR UPDATE", [treasury_account_id]);
    if (!t) throw new HttpError(404, 'Cash register not found');
    const { rowCount } = await c.query("SELECT 1 FROM accounting_cash_sessions WHERE treasury_account_id = $1 AND status = 'open'", [t.id]);
    if (rowCount) throw new HttpError(409, `${t.name} is already open`);
    const opening = await balanceOf(t.account_code, today(), c);
    const { rows: [cs] } = await c.query(`INSERT INTO accounting_cash_sessions (treasury_account_id, opened_by, opening_balance)
                                          VALUES ($1, $2, $3) RETURNING *`, [t.id, who.name, Math.round(opening)]);
    await audit(c, who, 'cash.open', 'cash_session', cs.id, { register: t.name, opening });
    return cs;
  });
}

/** A session with its movements: everything posted on the register's account since it was opened */
export async function getSession(id, db = { query }) {
  const { rows: [cs] } = await db.query(`
    SELECT cs.*, ta.name AS register, ta.account_code FROM accounting_cash_sessions cs
    JOIN accounting_treasury_accounts ta ON ta.id = cs.treasury_account_id WHERE cs.id = $1`, [id]);
  if (!cs) throw new HttpError(404, 'Cash session not found');
  const { rows: moves } = await db.query(`
    SELECT e.id AS entry_id, e.number, e.entry_date, e.label, e.reference, e.posted_at, l.debit, l.credit
    FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
    WHERE e.status = 'posted' AND l.account_code = $1 AND e.posted_at >= $2 AND e.posted_at <= $3
      AND COALESCE(e.source_type, '') <> 'cash_count'
    ORDER BY e.posted_at, e.id`, [cs.account_code, cs.opened_at, cs.closed_at ?? new Date('9999-12-31T00:00:00Z')]);
  const receipts = moves.reduce((s, m) => s + m.debit, 0);
  const payouts = moves.reduce((s, m) => s + m.credit, 0);
  return { ...cs, denominations: parseJson(cs.denominations), moves, receipts, payouts, expected_now: cs.opening_balance + receipts - payouts };
}

/**
 * Closing: the cashier counts the notes and coins (billetage). Expected = opening + receipts − payouts.
 * A difference is posted at once: shortage D 6588 / C 5711, surplus D 5711 / C 7588.
 */
export async function closeSession(id, { denominations = {}, counted, notes, confirm_difference = false }, who) {
  return tx(async (c) => {
    await lockBooks(c);
    const { rows: [cur] } = await c.query('SELECT * FROM accounting_cash_sessions WHERE id = $1 FOR UPDATE', [id]);
    if (!cur) throw new HttpError(404, 'Cash session not found');
    if (cur.status !== 'open') throw new HttpError(409, 'This session is already closed');
    const cs = await getSession(id, c);
    const count = Object.fromEntries(DENOMINATIONS.map((d) => [d, Math.max(0, int(denominations[d]))]));
    const fromCount = DENOMINATIONS.reduce((s, d) => s + d * count[d], 0);
    const total = counted !== undefined && counted !== null && counted !== '' ? int(counted) : fromCount;
    if (total < 0) throw new HttpError(400, 'The counted amount cannot be negative');
    const difference = total - cs.expected_now;
    // A large gap is usually a counting or recording mistake (or cash taken to the bank without an entry): confirm it first
    if (Math.abs(difference) > Math.max(50_000, cs.expected_now * 0.05) && !confirm_difference) {
      throw new HttpError(409, `Difference of ${difference} FCFA (expected ${cs.expected_now}, counted ${total}): count again, record the missing operations, or confirm the difference`);
    }
    if (difference && !notes?.trim()) throw new HttpError(400, 'Explain the difference in the notes');
    let entryId = null;
    if (difference) {
      const s = await getSettings(c);
      const lines = difference < 0
        ? [{ account: s['account.cash_shortage'], debit: -difference }, { account: cs.account_code, credit: -difference }]
        : [{ account: cs.account_code, debit: difference }, { account: s['account.cash_surplus'], credit: difference }];
      entryId = await createEntry(c, { journal: 'CA', date: today(), label: `${difference < 0 ? 'Manquant' : 'Excédent'} de caisse — ${cs.register} (session ${cs.id})`,
        lines, user: who, source: { type: 'cash_count', id: cs.id } });
    }
    await c.query(`UPDATE accounting_cash_sessions SET status = 'closed', closed_at = now(), closed_by = $2, expected = $3, counted = $4,
                   difference = $5, denominations = $6, notes = $7, entry_id = $8 WHERE id = $1`,
    [id, who.name, cs.expected_now, total, difference, JSON.stringify(count), notes || null, entryId]);
    await audit(c, who, 'cash.close', 'cash_session', cs.id, { expected: cs.expected_now, counted: total, difference });
    return getSession(id, c);
  });
}

// ---------- Bank / Mobile Money reconciliation (rapprochement) ----------

export async function listStatements(q) {
  const { rows } = await query(`
    SELECT bs.*, ta.name AS account_name, ta.account_code,
           (SELECT count(*)::int FROM accounting_statement_lines sl WHERE sl.statement_id = bs.id) AS lines,
           (SELECT count(*)::int FROM accounting_statement_lines sl WHERE sl.statement_id = bs.id AND sl.line_id IS NULL) AS unmatched
    FROM accounting_bank_statements bs JOIN accounting_treasury_accounts ta ON ta.id = bs.treasury_account_id
    WHERE ($1::int IS NULL OR bs.treasury_account_id = $1::int) ORDER BY bs.statement_date DESC, bs.id DESC`, [q.treasury_account_id || null]);
  return rows;
}

/** Statement lines: amount > 0 = money in (credited by the bank), < 0 = money out */
export async function createStatement({ treasury_account_id, statement_date, opening_balance, closing_balance, reference, lines = [] }, who) {
  if (!isDate(statement_date)) throw new HttpError(400, 'statement_date must be YYYY-MM-DD');
  const clean = lines.map((l, i) => {
    const amount = int(l.amount);
    if (!isDate(l.op_date) || !amount || !String(l.label ?? '').trim()) throw new HttpError(400, `Line ${i + 1}: date, label and a non-zero amount are required`);
    return [l.op_date, String(l.label).trim(), amount, l.reference || null];
  });
  const sum = clean.reduce((s, l) => s + l[2], 0);
  if (int(opening_balance) + sum !== int(closing_balance)) {
    throw new HttpError(400, `Opening ${int(opening_balance)} + lines ${sum} ≠ closing ${int(closing_balance)}: check the statement`);
  }
  return tx(async (c) => {
    const { rows: [t] } = await c.query('SELECT * FROM accounting_treasury_accounts WHERE id = $1', [treasury_account_id]);
    if (!t || t.kind === 'cash') throw new HttpError(400, 'Choose a bank or Mobile Money account');
    const { rows: [bs] } = await c.query(`INSERT INTO accounting_bank_statements (treasury_account_id, statement_date, opening_balance, closing_balance, reference, created_by)
                                          VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`, [t.id, statement_date, int(opening_balance), int(closing_balance), reference || null, who.name]);
    for (const l of clean) {
      await c.query('INSERT INTO accounting_statement_lines (statement_id, op_date, label, amount, reference) VALUES ($1, $2, $3, $4, $5)', [bs.id, ...l]);
    }
    await audit(c, who, 'bank.statement', 'bank_statement', bs.id, { account: t.account_code, lines: clean.length });
    return bs;
  });
}

/**
 * État de rapprochement: the book balance and the statement balance differ only by what one side has and the other
 * hasn't yet (cheques not cashed, bank fees not booked…). Matched lines explain the rest.
 */
export async function getStatement(id) {
  const { rows: [bs] } = await query(`SELECT bs.*, ta.name AS account_name, ta.account_code, ta.journal_code FROM accounting_bank_statements bs
                                      JOIN accounting_treasury_accounts ta ON ta.id = bs.treasury_account_id WHERE bs.id = $1`, [id]);
  if (!bs) throw new HttpError(404, 'Statement not found');
  const { rows: lines } = await query(`
    SELECT sl.*, e.number AS entry_number, e.id AS entry_id FROM accounting_statement_lines sl
    LEFT JOIN accounting_lines l ON l.id = sl.line_id LEFT JOIN accounting_entries e ON e.id = l.entry_id
    WHERE sl.statement_id = $1 ORDER BY sl.op_date, sl.id`, [id]);
  // Book lines on this account, up to the statement date, not matched to any statement yet
  const { rows: book } = await query(`
    SELECT l.id, l.debit, l.credit, (l.debit - l.credit) AS amount, e.number, e.entry_date, e.label, e.reference, e.id AS entry_id
    FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
    WHERE e.status = 'posted' AND l.account_code = $1 AND e.entry_date <= $2 AND ${NOT_CARRIED}
      AND NOT EXISTS (SELECT 1 FROM accounting_statement_lines sl WHERE sl.line_id = l.id)
    ORDER BY e.entry_date, e.id LIMIT 1000`, [bs.account_code, bs.statement_date]);
  const bookBalance = await balanceOf(bs.account_code, String(bs.statement_date).slice(0, 10));
  const unmatchedStatement = lines.filter((l) => !l.line_id);
  const inBooksOnly = book.reduce((s, l) => s + l.amount, 0);
  const onStatementOnly = unmatchedStatement.reduce((s, l) => s + l.amount, 0);
  return {
    ...bs, lines, book_unmatched: book,
    reconciliation: {
      book_balance: bookBalance, statement_balance: bs.closing_balance,
      in_books_only: inBooksOnly, on_statement_only: onStatementOnly,
      // adjusted balances agree when everything is explained
      adjusted_book: bookBalance + onStatementOnly, adjusted_statement: bs.closing_balance + inBooksOnly,
      difference: bookBalance + onStatementOnly - (bs.closing_balance + inBooksOnly),
    },
  };
}

export async function matchLine(statementId, statementLineId, lineId, who) {
  return tx(async (c) => {
    const { rows: [sl] } = await c.query('SELECT sl.*, ta.account_code FROM accounting_statement_lines sl JOIN accounting_bank_statements bs ON bs.id = sl.statement_id JOIN accounting_treasury_accounts ta ON ta.id = bs.treasury_account_id WHERE sl.id = $1 AND sl.statement_id = $2 FOR UPDATE', [statementLineId, statementId]);
    if (!sl) throw new HttpError(404, 'Statement line not found');
    if (lineId) {
      const { rows: [l] } = await c.query('SELECT l.*, e.status FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id WHERE l.id = $1', [lineId]);
      if (!l || l.account_code !== sl.account_code || l.status !== 'posted') throw new HttpError(400, 'Choose a posted line of the same account');
      if (l.debit - l.credit !== sl.amount) throw new HttpError(400, 'The amounts differ: they cannot be matched');
    }
    await c.query('UPDATE accounting_statement_lines SET line_id = $2 WHERE id = $1', [statementLineId, lineId || null]);
    await audit(c, who, lineId ? 'bank.match' : 'bank.unmatch', 'bank_statement', Number(statementId), { statement_line: Number(statementLineId), line: lineId || null });
  });
}

/** Matches lines with the same amount within 5 days (the reference, when given, decides between candidates) */
export async function autoMatch(statementId, who) {
  const st = await getStatement(statementId);
  const free = [...st.book_unmatched];
  let n = 0;
  const days = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;
  for (const sl of st.lines.filter((l) => !l.line_id)) {
    const candidates = free.filter((b) => b.amount === sl.amount && days(String(b.entry_date).slice(0, 10), String(sl.op_date).slice(0, 10)) <= 5);
    const pick = candidates.find((b) => sl.reference && (b.reference === sl.reference || b.label.includes(sl.reference))) ?? (candidates.length === 1 ? candidates[0] : null);
    if (!pick) continue;
    await matchLine(statementId, sl.id, pick.id, who);
    free.splice(free.indexOf(pick), 1);
    n++;
  }
  return { matched: n };
}

/** Books a statement line the school didn't have yet (bank fees, interest, MoMo commission) and matches it */
export async function bookLine(statementId, statementLineId, { account, label }, who) {
  const st = await getStatement(statementId);
  const sl = st.lines.find((l) => l.id === Number(statementLineId));
  if (!sl || sl.line_id) throw new HttpError(400, 'Choose an unmatched statement line');
  if (!account) throw new HttpError(400, 'Choose the counterpart account (e.g. 631 bank charges)');
  const entryId = await tx(async (c) => createEntry(c, {
    journal: st.journal_code, date: String(sl.op_date).slice(0, 10), label: label?.trim() || sl.label, reference: sl.reference, user: who,
    lines: sl.amount > 0
      ? [{ account: st.account_code, debit: sl.amount }, { account, credit: sl.amount }]
      : [{ account, debit: -sl.amount }, { account: st.account_code, credit: -sl.amount }],
  }));
  const { rows: [l] } = await query('SELECT id FROM accounting_lines WHERE entry_id = $1 AND account_code = $2', [entryId, st.account_code]);
  await matchLine(statementId, sl.id, l.id, who);
  return { entry_id: entryId };
}
