import { query } from '../../db/pool.js';
import { hashOf, parseJson } from './engine.js';
import { range } from './ledger.service.js';

export const AUDIT = {
  baseSql: 'SELECT id, at, user_id, user_name, action, entity, entity_id, details, ip FROM accounting_audit_log',
  orderBy: 'at DESC, id DESC',
  searchColumns: ['user_name', 'action', 'entity'],
  filters: ['action', 'entity', 'user_id'],
};
export const parseAuditRows = (rows) => rows.map((r) => ({ ...r, details: parseJson(r.details) }));

/**
 * Recomputes the SHA-256 chain over every posted entry, in posting order.
 * Any entry changed behind the application's back (direct SQL with the triggers dropped…) shows up here.
 */
export async function verifyChain() {
  const { rows: entries } = await query(`SELECT id, posted_seq, number, journal_code, entry_date, label, reference, hash
                                         FROM accounting_entries WHERE status = 'posted' ORDER BY posted_seq`);
  const { rows: lines } = await query(`SELECT l.entry_id, l.account_code, l.third_party_id, l.debit, l.credit
                                       FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
                                       WHERE e.status = 'posted' ORDER BY l.entry_id, l.line_no`);
  const byEntry = new Map();
  for (const l of lines) (byEntry.get(l.entry_id) ?? byEntry.set(l.entry_id, []).get(l.entry_id)).push(l);
  let prev = null;
  const broken = [];
  let expectedSeq = 1;
  for (const e of entries) {
    if (e.posted_seq !== expectedSeq) broken.push({ id: e.id, number: e.number, reason: 'gap', expected_seq: expectedSeq, seq: e.posted_seq });
    expectedSeq = e.posted_seq + 1;
    const h = hashOf(prev, e.posted_seq, e, byEntry.get(e.id) ?? []);
    if (h !== e.hash) broken.push({ id: e.id, number: e.number, reason: 'hash' });
    prev = e.hash;
    if (broken.length >= 50) break;
  }
  const { rows: [st] } = await query('SELECT posted_seq, last_hash FROM accounting_state WHERE id = 1');
  const headOk = !entries.length || (entries.at(-1).hash === st.last_hash && entries.at(-1).posted_seq === st.posted_seq);
  return { ok: !broken.length && headOk, entries: entries.length, broken, head_ok: headOk, checked_at: new Date().toISOString() };
}

const fecDate = (d) => (d ? String(d).slice(0, 10).replace(/-/g, '') : '');
const fecAmount = (n) => (Number(n) || 0).toFixed(2).replace('.', ',');
const clean = (s) => String(s ?? '').replace(/[|\r\n\t]/g, ' ').trim();

/**
 * FEC-style export (fichier des écritures comptables): one line per entry line, the 18 standard columns,
 * pipe-separated. Accountants and audit software import it as is.
 */
export async function fecExport(q) {
  const { fy, from, to } = await range(q);
  const { rows } = await query(`
    SELECT e.journal_code, j.label AS journal_label, e.number, e.entry_date, l.account_code, a.label AS account_label,
           t.code AS aux_code, t.name AS aux_label, e.reference, e.label, l.label AS line_label, l.debit, l.credit,
           e.posted_at, l.currency, l.currency_amount
    FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
    JOIN accounting_journals j ON j.code = e.journal_code
    JOIN accounting_accounts a ON a.code = l.account_code
    LEFT JOIN accounting_third_parties t ON t.id = l.third_party_id
    WHERE e.status = 'posted' AND e.fiscal_year_id = $1 AND e.entry_date >= $2 AND e.entry_date <= $3
    ORDER BY e.posted_seq, l.line_no`, [fy.id, from, to]);
  const head = ['JournalCode', 'JournalLib', 'EcritureNum', 'EcritureDate', 'CompteNum', 'CompteLib', 'CompAuxNum', 'CompAuxLib',
    'PieceRef', 'PieceDate', 'EcritureLib', 'Debit', 'Credit', 'EcritureLet', 'DateLet', 'ValidDate', 'Montantdevise', 'Idevise'];
  const body = rows.map((r) => [r.journal_code, r.journal_label, r.number, fecDate(r.entry_date), r.account_code, r.account_label,
    r.aux_code, r.aux_label, r.reference || r.number, fecDate(r.entry_date), r.line_label || r.label, fecAmount(r.debit), fecAmount(r.credit),
    '', '', fecDate(r.posted_at instanceof Date ? r.posted_at.toISOString() : r.posted_at), r.currency_amount ? fecAmount(r.currency_amount) : '', r.currency ?? '']
    .map(clean).join('|'));
  return { filename: `FEC-${fy.code}-${fecDate(from)}-${fecDate(to)}.txt`, content: [head.join('|'), ...body].join('\r\n') };
}
