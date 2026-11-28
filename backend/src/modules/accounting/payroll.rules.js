/**
 * Payroll rules per CEMAC country. Rates and scales live in code (like the roles) so every change is reviewed.
 * Cameroon is the reference implementation (CNPS, IRPP + CAC, CFC, FNE, RAV, TDL). The other countries use the
 * generic model below with indicative rates: check them against the current finance law before the first payroll
 * (`verified: false` shows a warning on the payroll page).
 *
 * compute(pay) receives the gross pay split { base, hourly, housing, transport, other, gross, children, married }
 * and returns { employee: [...deductions], employer: [...charges] }, each { code, label, base, rate, amount, account }.
 * account is a settings key: social (431), payroll_tax (4472) or payroll_other_tax (4478).
 */

const round = (n) => Math.round(n);

/** Tax on `amount` with a progressive scale [[upTo, ratePct], …] (last upTo = Infinity) */
export function progressive(amount, scale) {
  let tax = 0;
  let from = 0;
  for (const [upTo, rate] of scale) {
    if (amount <= from) break;
    tax += (Math.min(amount, upTo) - from) * (rate / 100);
    from = upTo;
  }
  return tax;
}
/** Fixed amount for the bracket `amount` falls in: [[upTo, amount], …] */
const bracket = (amount, table) => table.find(([upTo]) => amount <= upTo)?.[1] ?? table.at(-1)[1];

// ---------- Cameroon ----------
const CM_IRPP = [[2_000_000, 10], [3_000_000, 15], [5_000_000, 25], [Infinity, 35]];
// Redevance audiovisuelle (monthly, on gross pay)
const CM_RAV = [[50_000, 0], [100_000, 750], [200_000, 1950], [300_000, 3250], [400_000, 4550], [500_000, 5850],
  [600_000, 7150], [700_000, 8450], [800_000, 9750], [900_000, 11_050], [1_000_000, 12_350], [Infinity, 13_000]];
// Taxe de développement local (monthly, on base salary)
const CM_TDL = [[62_000, 0], [75_000, 250], [100_000, 500], [125_000, 750], [150_000, 1000], [200_000, 1250],
  [250_000, 1500], [300_000, 2000], [500_000, 2250], [Infinity, 2500]];

function cameroon(p) {
  const cnpsBase = Math.min(p.gross, 750_000);           // CNPS ceiling: 750,000 FCFA a month
  const pvid = round(cnpsBase * 0.042);                    // pension (Pension vieillesse, invalidité, décès)
  // IRPP: 30 % professional expenses, minus the employee's pension contribution, 500,000 a year allowance
  const annual = Math.max(0, (p.gross * 0.7 - pvid) * 12 - 500_000);
  const irpp = p.gross < 62_000 ? 0 : round(progressive(annual, CM_IRPP) / 12);
  return {
    employee: [
      { code: 'PVID', label: 'CNPS — pension (PVID)', base: cnpsBase, rate: 4.2, amount: pvid, account: 'social' },
      { code: 'IRPP', label: 'IRPP', base: round(annual / 12), rate: null, amount: irpp, account: 'payroll_tax' },
      { code: 'CAC', label: 'Centimes additionnels communaux (10 % IRPP)', base: irpp, rate: 10, amount: round(irpp * 0.1), account: 'payroll_tax' },
      { code: 'CFC', label: 'Crédit foncier (CFC)', base: p.gross, rate: 1, amount: round(p.gross * 0.01), account: 'payroll_other_tax' },
      { code: 'RAV', label: 'Redevance audiovisuelle (RAV)', base: p.gross, rate: null, amount: bracket(p.gross, CM_RAV), account: 'payroll_other_tax' },
      { code: 'TDL', label: 'Taxe de développement local (TDL)', base: p.base, rate: null, amount: bracket(p.base, CM_TDL), account: 'payroll_other_tax' },
    ],
    employer: [
      { code: 'PVID_E', label: 'CNPS — pension (PVID)', base: cnpsBase, rate: 4.2, amount: round(cnpsBase * 0.042), account: 'social' },
      { code: 'PF', label: 'CNPS — prestations familiales', base: cnpsBase, rate: 7, amount: round(cnpsBase * 0.07), account: 'social' },
      { code: 'AT', label: 'CNPS — accidents du travail (groupe A)', base: cnpsBase, rate: 1.75, amount: round(cnpsBase * 0.0175), account: 'social' },
      { code: 'CFC_E', label: 'Crédit foncier (CFC) — part patronale', base: p.gross, rate: 1.5, amount: round(p.gross * 0.015), account: 'payroll_other_tax' },
      { code: 'FNE', label: 'Fonds national de l’emploi (FNE)', base: p.gross, rate: 1, amount: round(p.gross * 0.01), account: 'payroll_other_tax' },
    ],
  };
}

/**
 * Generic model: social security (employee / employer rates up to a ceiling) and a progressive income tax on
 * (gross − employee social) × (1 − professional allowance), with an optional family quotient (parts).
 */
function generic(cfg) {
  return (p) => {
    const base = Math.min(p.gross, cfg.ceiling ?? Infinity);
    const social = round(base * cfg.employee / 100);
    const taxable = Math.max(0, (p.gross - social) * (1 - (cfg.professional ?? 0) / 100));
    const parts = cfg.quotient ? Math.min(cfg.maxParts ?? 6.5, (p.married ? 2 : 1) + 0.5 * p.children) : 1;
    const tax = round((progressive((taxable * 12) / parts, cfg.scale) * parts) / 12);
    return {
      employee: [
        { code: 'SS', label: `${cfg.fund} — part salariale`, base, rate: cfg.employee, amount: social, account: 'social' },
        { code: 'IR', label: cfg.taxLabel, base: round(taxable), rate: null, amount: tax, account: 'payroll_tax' },
      ],
      employer: [
        { code: 'SS_E', label: `${cfg.fund} — part patronale`, base, rate: cfg.employer, amount: round(base * cfg.employer / 100), account: 'social' },
      ],
    };
  };
}

export const COUNTRIES = {
  CM: { name: 'Cameroun', fund: 'CNPS', verified: true, compute: cameroon },
  GA: { name: 'Gabon', fund: 'CNSS / CNAMGS', verified: false, compute: generic({
    fund: 'CNSS + CNAMGS', employee: 4.5, employer: 20.1, ceiling: 1_500_000, professional: 20, quotient: true, taxLabel: 'IRPP',
    scale: [[1_500_000, 0], [1_920_000, 5], [2_700_000, 10], [3_600_000, 15], [5_160_000, 20], [7_500_000, 25], [11_000_000, 30], [Infinity, 35]] }) },
  CG: { name: 'Congo', fund: 'CNSS', verified: false, compute: generic({
    fund: 'CNSS', employee: 4, employer: 20.28, ceiling: 1_200_000, professional: 20, quotient: true, taxLabel: 'IRPP',
    scale: [[464_000, 1], [1_000_000, 10], [3_000_000, 25], [Infinity, 40]] }) },
  TD: { name: 'Tchad', fund: 'CNPS', verified: false, compute: generic({
    fund: 'CNPS', employee: 3.5, employer: 16.5, ceiling: 500_000, professional: 0, quotient: false, taxLabel: 'IRPP',
    scale: [[800_000, 0], [2_500_000, 10], [7_500_000, 20], [12_500_000, 30], [Infinity, 35]] }) },
  CF: { name: 'Centrafrique', fund: 'CNSS', verified: false, compute: generic({
    fund: 'CNSS', employee: 3, employer: 19, ceiling: 500_000, professional: 15, quotient: false, taxLabel: 'IRPP',
    scale: [[1_200_000, 0], [3_000_000, 10], [6_000_000, 20], [12_000_000, 30], [Infinity, 40]] }) },
  GQ: { name: 'Guinée équatoriale', fund: 'INSESO', verified: false, compute: generic({
    fund: 'INSESO', employee: 4.5, employer: 21.5, professional: 0, quotient: false, taxLabel: 'IRPF',
    scale: [[1_000_000, 0], [3_000_000, 10], [5_000_000, 15], [10_000_000, 20], [15_000_000, 25], [20_000_000, 30], [Infinity, 35]] }) },
};

/** Full payslip figures for one employee and month */
export function computePay(country, emp, hours = 0) {
  const rules = COUNTRIES[country] ?? COUNTRIES.CM;
  const hourly = emp.contract === 'vacataire' ? round(hours * emp.hourly_rate) : 0;
  const base = emp.contract === 'vacataire' ? 0 : emp.base_salary;
  const p = { base, hourly, housing: emp.housing_allowance, transport: emp.transport_allowance, other: emp.other_allowance,
    children: emp.children ?? 0, married: !!emp.is_married };
  p.gross = p.base + p.hourly + p.housing + p.transport + p.other;
  const { employee, employer } = rules.compute(p);
  const deductions = employee.reduce((s, d) => s + d.amount, 0);
  const charges = employer.reduce((s, d) => s + d.amount, 0);
  return { country, verified: rules.verified, earnings: p, gross: p.gross, taxable: p.gross, employee, employer,
    employee_deductions: deductions, employer_charges: charges, net: p.gross - deductions, cost: p.gross + charges };
}
