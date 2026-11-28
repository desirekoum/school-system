import { query } from '../../db/pool.js';
import { HttpError } from '../../middleware/errors.js';
import { audit, createEntry, flag, getSettings, int, isDate, parseJson, thirdParty, today, tx } from './engine.js';
import { resolveTreasury } from './treasury.service.js';
import { computePay, COUNTRIES } from './payroll.rules.js';

/**
 * Payroll: employees (sub-ledger 422), monthly runs and payslips.
 * draft (computed, editable hours) → validated (PA entry) → paid (treasury entry).
 *   Validation:  D 661x/6618 salaries and hourly pay, 663x allowances, 6641 employer social, 6413 employer payroll taxes
 *                C 422 net per employee, 431 social security, 4472 IRPP/CAC, 4478 other levies
 *   Payment:     D 422 per employee / C treasury (one entry per payment method)
 * Vacataires are paid by the hour: hours come from the attendance calls of the month, or else from the timetable.
 */

const CONTRACT = { permanent: 'permanent', part_time: 'vacataire', temporary: 'fixed_term' };
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

// ---------- Employees ----------

export const EMPLOYEES = {
  baseSql: `SELECT e.*, t.email AS teacher_email FROM accounting_employees e LEFT JOIN teachers t ON t.id = e.teacher_id`,
  orderBy: 'last_name, first_name',
  searchColumns: ['matricule', 'first_name', 'last_name', 'position'],
  filters: ['contract', 'is_active'],
};

export async function saveEmployee(id, b, who) {
  for (const f of ['matricule', 'first_name', 'last_name']) if (!String(b[f] ?? '').trim()) throw new HttpError(400, `Missing: ${f}`);
  if (b.contract && !['permanent', 'fixed_term', 'vacataire'].includes(b.contract)) throw new HttpError(400, 'contract: permanent, fixed_term or vacataire');
  if (b.hire_date && !isDate(b.hire_date)) throw new HttpError(400, 'hire_date must be YYYY-MM-DD');
  const money = (k) => Math.max(0, int(b[k]));
  const vals = [b.matricule.trim(), b.first_name.trim(), b.last_name.trim(), b.teacher_id || null, b.position || null, b.contract || 'permanent',
    money('base_salary'), money('hourly_rate'), money('housing_allowance'), money('transport_allowance'), money('other_allowance'),
    Math.max(0, int(b.children)), !!b.is_married, b.social_number || null, b.niu || null, b.payment_method || 'bank_transfer',
    b.bank_account || null, b.hire_date || null, b.is_active !== false];
  const cols = `matricule = $2, first_name = $3, last_name = $4, teacher_id = $5, position = $6, contract = $7, base_salary = $8, hourly_rate = $9,
    housing_allowance = $10, transport_allowance = $11, other_allowance = $12, children = $13, is_married = $14, social_number = $15, niu = $16,
    payment_method = $17, bank_account = $18, hire_date = $19, is_active = $20`;
  const { rows: [e] } = id
    ? await query(`UPDATE accounting_employees SET ${cols} WHERE id = $1 RETURNING *`, [id, ...vals])
    : await query(`INSERT INTO accounting_employees (matricule, first_name, last_name, teacher_id, position, contract, base_salary, hourly_rate,
                   housing_allowance, transport_allowance, other_allowance, children, is_married, social_number, niu, payment_method, bank_account, hire_date, is_active)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING *`, vals);
  if (!e) throw new HttpError(404, 'Employee not found');
  if (id) await query('UPDATE accounting_third_parties SET name = $2 WHERE employee_id = $1', [e.id, `${e.last_name} ${e.first_name}`]);
  await audit({ query }, who, id ? 'employee.update' : 'employee.create', 'employee', e.id, { matricule: e.matricule });
  return e;
}

/** Creates an employee for each active teacher that has none (contract, salary and hourly rate copied from the teacher file) */
export async function importTeachers(who) {
  const { rows } = await query(`SELECT t.* FROM teachers t WHERE t.status <> 'left'
                                AND NOT EXISTS (SELECT 1 FROM accounting_employees e WHERE e.teacher_id = t.id) ORDER BY t.id`);
  let created = 0;
  for (const t of rows) {
    // A temporary teacher paid by the hour (no monthly salary) is a vacataire
    const contract = !Number(t.salary) && Number(t.hourly_rate) ? 'vacataire' : CONTRACT[t.contract_type] ?? 'permanent';
    const { rowCount } = await query(`INSERT INTO accounting_employees (matricule, first_name, last_name, teacher_id, position, contract, base_salary, hourly_rate, bank_account, hire_date)
                                      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`,
    [t.employee_number || `ENS${String(t.id).padStart(4, '0')}`, t.first_name, t.last_name, t.id, t.specialty ? `Enseignant (${t.specialty})` : 'Enseignant',
      contract, contract === 'vacataire' ? 0 : int(t.salary), int(t.hourly_rate), t.bank_account || null, t.hire_date || null]);
    created += rowCount;
  }
  await audit({ query }, who, 'employee.import_teachers', 'employee', null, { created });
  return { created, skipped: rows.length - created };
}

// ---------- Hours of vacataires ----------

const minutes = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const lastDay = (period) => new Date(Date.UTC(+period.slice(0, 4), +period.slice(5, 7), 0)).toISOString().slice(0, 10);

/** Hours taught per teacher in the month: attendance calls taken, or else the weekly timetable × the weekdays of the month */
export async function teachingHours(db, period) {
  const from = `${period}-01`;
  const to = lastDay(period);
  const out = new Map();
  const { rows: calls } = await db.query(`SELECT teacher_id, start_time, end_time FROM attendance_sessions
                                          WHERE teacher_id IS NOT NULL AND date >= $1 AND date <= $2`, [from, to]);
  for (const r of calls) {
    const h = out.get(r.teacher_id) ?? { hours: 0, source: 'attendance' };
    h.hours += (minutes(r.end_time) - minutes(r.start_time)) / 60;
    out.set(r.teacher_id, h);
  }
  // Timetable fallback for teachers without any call this month (classes of the latest school year)
  const { rows: slots } = await db.query(`
    SELECT COALESCE(s.teacher_id, cc.teacher_id) AS teacher_id, s.weekday, s.start_time, s.end_time
    FROM timetable_slots s JOIN classes c ON c.id = s.class_id
    LEFT JOIN class_courses cc ON cc.class_id = s.class_id AND cc.course_id = s.course_id
    WHERE c.academic_year = (SELECT MAX(academic_year) FROM classes)`);
  const weekdays = new Map();
  for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) {
    const iso = d.getUTCDay() || 7;
    weekdays.set(iso, (weekdays.get(iso) ?? 0) + 1);
  }
  const planned = new Map();
  for (const s of slots) {
    if (!s.teacher_id || out.has(s.teacher_id)) continue;
    planned.set(s.teacher_id, (planned.get(s.teacher_id) ?? 0) + ((minutes(s.end_time) - minutes(s.start_time)) / 60) * (weekdays.get(Number(s.weekday)) ?? 0));
  }
  for (const [id, hours] of planned) out.set(id, { hours, source: 'timetable' });
  for (const h of out.values()) h.hours = Math.round(h.hours * 100) / 100;
  return out;
}

// ---------- Runs ----------

export async function listRuns() {
  return (await query(`SELECT r.*, (SELECT count(*)::int FROM accounting_payslips p WHERE p.run_id = r.id) AS employees
                       FROM accounting_payroll_runs r ORDER BY r.period DESC`)).rows;
}

export async function getRun(id, db = { query }) {
  const { rows: [r] } = await db.query('SELECT * FROM accounting_payroll_runs WHERE id = $1', [id]);
  if (!r) throw new HttpError(404, 'Payroll run not found');
  const { rows } = await db.query(`SELECT p.*, e.matricule, e.first_name, e.last_name, e.contract, e.position, e.payment_method
                                   FROM accounting_payslips p JOIN accounting_employees e ON e.id = p.employee_id WHERE p.run_id = $1
                                   ORDER BY e.last_name, e.first_name`, [id]);
  const payslips = rows.map((p) => ({ ...p, hours: Number(p.hours), details: parseJson(p.details) }));
  const sum = (k) => payslips.reduce((s, p) => s + p[k], 0);
  return { ...r, rules: { country: r.country, name: COUNTRIES[r.country]?.name, verified: COUNTRIES[r.country]?.verified ?? false },
    payslips, totals: { gross: sum('gross'), employee_deductions: sum('employee_deductions'), employer_charges: sum('employer_charges'), net: sum('net') } };
}

/** (Re)computes every payslip of a draft run. `hours` = { employee_id: hours } overrides the hours found for vacataires */
async function computeRun(c, run, hours = {}) {
  await c.query('DELETE FROM accounting_payslips WHERE run_id = $1', [run.id]);
  const { rows: emps } = await c.query(`SELECT * FROM accounting_employees WHERE is_active = true AND (hire_date IS NULL OR hire_date <= $1) ORDER BY id`, [lastDay(run.period)]);
  const taught = await teachingHours(c, run.period);
  let gross = 0; let net = 0; let cost = 0;
  for (const e of emps) {
    const found = e.teacher_id ? taught.get(e.teacher_id) : null;
    const h = hours[e.id] !== undefined ? Math.max(0, Number(hours[e.id]) || 0) : (e.contract === 'vacataire' ? found?.hours ?? 0 : 0);
    const pay = computePay(run.country, e, h);
    if (!pay.gross) continue;                                  // a vacataire who taught nothing this month
    pay.hours_source = e.contract !== 'vacataire' ? null : hours[e.id] !== undefined ? 'manual' : found?.source ?? null;
    await c.query(`INSERT INTO accounting_payslips (run_id, employee_id, hours, gross, taxable, employee_deductions, employer_charges, net, details)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [run.id, e.id, h, pay.gross, pay.taxable, pay.employee_deductions, pay.employer_charges, pay.net, JSON.stringify(pay)]);
    gross += pay.gross; net += pay.net; cost += pay.cost;
  }
  await c.query('UPDATE accounting_payroll_runs SET gross = $2, net = $3, employer_cost = $4 WHERE id = $1', [run.id, gross, net, cost]);
}

export async function createRun({ period, hours }, who) {
  if (!MONTH.test(period ?? '')) throw new HttpError(400, 'period must be YYYY-MM');
  const s = await getSettings();
  const id = await tx(async (c) => {
    const { rows: [dup] } = await c.query('SELECT id FROM accounting_payroll_runs WHERE period = $1', [period]);
    if (dup) throw new HttpError(409, `The payroll of ${period} already exists`);
    const { rows: [r] } = await c.query('INSERT INTO accounting_payroll_runs (period, country, created_by) VALUES ($1, $2, $3) RETURNING *',
      [period, COUNTRIES[s['school.country']] ? s['school.country'] : 'CM', who.name]);
    await computeRun(c, r, hours);
    await audit(c, who, 'payroll.create', 'payroll_run', r.id, { period });
    return r.id;
  });
  return getRun(id);
}

async function draftRun(c, id) {
  const { rows: [r] } = await c.query('SELECT * FROM accounting_payroll_runs WHERE id = $1 FOR UPDATE', [id]);
  if (!r) throw new HttpError(404, 'Payroll run not found');
  if (r.status !== 'draft') throw new HttpError(409, 'A validated payroll is frozen');
  return r;
}

export async function recomputeRun(id, { hours } = {}, who) {
  await tx(async (c) => {
    const r = await draftRun(c, id);
    await computeRun(c, r, hours);
    await audit(c, who, 'payroll.recompute', 'payroll_run', r.id);
  });
  return getRun(id);
}

export async function deleteRun(id, who) {
  await tx(async (c) => {
    await draftRun(c, id);
    await c.query('DELETE FROM accounting_payroll_runs WHERE id = $1', [id]);
    await audit(c, who, 'payroll.delete', 'payroll_run', Number(id));
  });
}

/** Posts the payroll entry (journal PA, dated the last day of the month) */
export async function validateRun(id, who) {
  await tx(async (c) => {
    const s = await getSettings(c);
    const r = await draftRun(c, id);
    if (flag(s, 'accounting.four_eyes') && r.created_by === who.name) throw new HttpError(403, 'Four-eyes rule: the payroll is validated by someone other than who prepared it');
    const run = await getRun(id, c);
    if (!run.payslips.length) throw new HttpError(409, 'The payroll has no payslip');
    const debit = new Map();
    const credit = new Map();
    const add = (m, account, amount) => amount && m.set(account, (m.get(account) ?? 0) + amount);
    const lines = [];
    for (const p of run.payslips) {
      const e = p.details.earnings;
      add(debit, s['account.salaries'], e.base);
      add(debit, s['account.hourly_pay'], e.hourly);
      add(debit, s['account.housing'], e.housing);
      add(debit, s['account.transport_allowance'], e.transport);
      add(debit, s['account.other_allowance'], e.other);
      for (const d of p.details.employer) add(debit, d.account === 'social' ? s['account.employer_social'] : s['account.employer_tax'], d.amount);
      for (const d of [...p.details.employee, ...p.details.employer]) add(credit, s[`account.${d.account}`], d.amount);
      lines.push({ account: s['account.staff'], third_party_id: await thirdParty(c, 'employee', p.employee_id), credit: p.net, label: `Net ${p.last_name} ${p.first_name}` });
    }
    for (const [account, amount] of debit) lines.unshift({ account, debit: amount });
    for (const [account, amount] of credit) lines.push({ account, credit: amount });
    const entryId = await createEntry(c, { journal: 'PA', date: lastDay(r.period), label: `Paie ${r.period}`, reference: `PAIE-${r.period}`,
      lines, source: { type: 'payroll', id: r.id, amount: run.totals.gross }, user: who });
    await c.query(`UPDATE accounting_payroll_runs SET status = 'validated', entry_id = $2, validated_by = $3, validated_at = now() WHERE id = $1`, [r.id, entryId, who.name]);
    await audit(c, who, 'payroll.validate', 'payroll_run', r.id, { entry_id: entryId, net: run.totals.net });
  });
  return getRun(id);
}

/** Pays the net salaries: one treasury entry per payment method (each employee's own, unless `method` forces one) */
export async function payRun(id, { method, treasury_account, paid_at = today(), reference }, who) {
  if (!isDate(paid_at) || paid_at > today()) throw new HttpError(400, 'paid_at must be a date, not in the future');
  await tx(async (c) => {
    const s = await getSettings(c);
    const { rows: [r] } = await c.query('SELECT * FROM accounting_payroll_runs WHERE id = $1 FOR UPDATE', [id]);
    if (!r) throw new HttpError(404, 'Payroll run not found');
    if (r.status !== 'validated') throw new HttpError(409, r.status === 'paid' ? 'Already paid' : 'Validate the payroll before paying it');
    const run = await getRun(id, c);
    const groups = new Map();
    for (const p of run.payslips) {
      const m = method || p.payment_method || 'bank_transfer';
      groups.set(m, [...(groups.get(m) ?? []), p]);
    }
    const entries = [];
    for (const [m, slips] of groups) {
      const t = await resolveTreasury(c, { account: method ? treasury_account : undefined, method: m });
      const total = slips.reduce((sum, p) => sum + p.net, 0);
      const lines = [];
      for (const p of slips) lines.push({ account: s['account.staff'], third_party_id: await thirdParty(c, 'employee', p.employee_id), debit: p.net, label: `${p.last_name} ${p.first_name}` });
      lines.push({ account: t.account_code, credit: total });
      entries.push(await createEntry(c, { journal: t.journal_code, date: paid_at, label: `Paiement salaires ${r.period} (${m})`, reference: reference || `PAIE-${r.period}`,
        lines, source: { type: 'payroll_payment', id: r.id, amount: total }, user: who }));
    }
    await c.query(`UPDATE accounting_payroll_runs SET status = 'paid', payment_entry_id = $2, paid_at = $3 WHERE id = $1`, [r.id, entries[0], paid_at]);
    await audit(c, who, 'payroll.pay', 'payroll_run', r.id, { entries });
  });
  return getRun(id);
}

/** One payslip with what the bulletin de paie prints */
export async function getPayslip(id) {
  const { rows: [p] } = await query(`SELECT p.*, r.period, r.country, r.status AS run_status, e.matricule, e.first_name, e.last_name, e.position, e.contract,
                                            e.social_number, e.niu, e.children, e.is_married, e.hire_date, e.bank_account, e.payment_method
                                     FROM accounting_payslips p JOIN accounting_payroll_runs r ON r.id = p.run_id
                                     JOIN accounting_employees e ON e.id = p.employee_id WHERE p.id = $1`, [id]);
  if (!p) throw new HttpError(404, 'Payslip not found');
  const s = await getSettings();
  return { ...p, hours: Number(p.hours), details: parseJson(p.details),
    school: { name: s['school.name'], address: s['school.address'], city: s['school.city'], niu: s['school.niu'], rccm: s['school.rccm'] } };
}

/** Countries with payroll rules, for the settings page */
export const payrollCountries = () => Object.entries(COUNTRIES).map(([code, c]) => ({ code, name: c.name, fund: c.fund, verified: c.verified }));
