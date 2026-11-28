import ExcelJS from 'exceljs';
import { query } from '../../db/pool.js';
import { getSettings, isDate } from './engine.js';
import { fiscalYear, trialBalance } from './ledger.service.js';

/**
 * États financiers SYSCOHADA révisé, with the official REF codes so the figures can be keyed into the DSF:
 *   Bilan (AD…BZ actif, CA…DZ passif), Compte de résultat (TA…XI), Tableau des flux de trésorerie (ZA…ZH),
 *   Système minimal de trésorerie (SMT, small entities) and a few notes.
 * Every balance goes to exactly one line: the longest matching account prefix wins (2845 → AN vehicles rather than AM
 * equipment). Class-4 and class-5 balances go to the asset or the liability side by their sign, third party by third party
 * (a parent who overpaid is a liability, not a negative receivable).
 * N-1 comparatives come from the previous fiscal year.
 */

// ---------- Bilan ----------

const L = (ref, fr, en, prefixes, opts = {}) => ({ ref, fr, en, prefixes, ...opts });
const T = (ref, fr, en, sum) => ({ ref, fr, en, sum });

const ACTIF = [
  L('AE', 'Frais de développement et de prospection', 'Development costs', ['211']),
  L('AF', 'Brevets, licences, logiciels et droits similaires', 'Patents, licences, software', ['212', '213', '214']),
  L('AG', 'Fonds commercial et droit au bail', 'Goodwill and leasehold rights', ['215', '216']),
  L('AH', 'Autres immobilisations incorporelles', 'Other intangible assets', ['21']),
  T('AD', 'IMMOBILISATIONS INCORPORELLES', 'INTANGIBLE ASSETS', ['AE', 'AF', 'AG', 'AH']),
  L('AJ', 'Terrains', 'Land', ['22']),
  L('AK', 'Bâtiments', 'Buildings', ['231', '232', '233', '237']),
  L('AL', 'Aménagements, agencements et installations', 'Fixtures and fittings', ['23']),
  L('AM', 'Matériel, mobilier et actifs biologiques', 'Equipment and furniture', ['24']),
  L('AN', 'Matériel de transport', 'Vehicles', ['245']),
  T('AI', 'IMMOBILISATIONS CORPORELLES', 'TANGIBLE ASSETS', ['AJ', 'AK', 'AL', 'AM', 'AN']),
  L('AP', 'Avances et acomptes versés sur immobilisations', 'Advances paid on fixed assets', ['25']),
  L('AR', 'Titres de participation', 'Equity investments', ['26']),
  L('AS', 'Autres immobilisations financières', 'Other financial assets', ['27']),
  T('AQ', 'IMMOBILISATIONS FINANCIÈRES', 'FINANCIAL ASSETS', ['AR', 'AS']),
  T('AZ', 'TOTAL ACTIF IMMOBILISÉ', 'TOTAL NON-CURRENT ASSETS', ['AD', 'AI', 'AP', 'AQ']),
  L('BA', 'Actif circulant HAO', 'Non-operating current assets', ['485', '488'], { side: 'debit' }),
  L('BB', 'Stocks et encours', 'Inventories', ['3']),
  L('BH', 'Fournisseurs, avances versées', 'Supplier advances', ['40'], { side: 'debit' }),
  L('BI', 'Clients (familles, élèves)', 'Trade receivables (families, students)', ['41'], { side: 'debit' }),
  L('BJ', 'Autres créances', 'Other receivables', ['42', '43', '44', '45', '46', '47', '48'], { side: 'debit' }),
  T('BG', 'CRÉANCES ET EMPLOIS ASSIMILÉS', 'RECEIVABLES', ['BH', 'BI', 'BJ']),
  T('BK', 'TOTAL ACTIF CIRCULANT', 'TOTAL CURRENT ASSETS', ['BA', 'BB', 'BG']),
  L('BQ', 'Titres de placement', 'Short-term investments', ['50'], { side: 'debit' }),
  L('BR', 'Valeurs à encaisser', 'Items to be collected', ['51'], { side: 'debit' }),
  L('BS', 'Banques, chèques postaux, caisse et assimilés', 'Bank, Mobile Money and cash', ['52', '53', '54', '55', '56', '57', '58'], { side: 'debit' }),
  T('BT', 'TOTAL TRÉSORERIE-ACTIF', 'TOTAL CASH (ASSETS)', ['BQ', 'BR', 'BS']),
  L('BU', 'Écart de conversion-Actif', 'Translation difference (assets)', ['478']),
  T('BZ', 'TOTAL GÉNÉRAL', 'GRAND TOTAL', ['AZ', 'BK', 'BT', 'BU']),
];

const PASSIF = [
  L('CA', 'Capital', 'Share capital / endowment', ['101', '102', '103', '104']),
  L('CB', 'Apporteurs capital non appelé (−)', 'Uncalled capital (−)', ['109']),
  L('CD', 'Primes liées au capital social', 'Share premiums', ['105']),
  L('CE', 'Écarts de réévaluation', 'Revaluation surplus', ['106']),
  L('CF', 'Réserves indisponibles', 'Restricted reserves', ['111', '112', '113']),
  L('CG', 'Réserves libres', 'Free reserves', ['11']),
  L('CH', 'Report à nouveau (+ ou −)', 'Retained earnings (+ or −)', ['12', '13']),
  L('CJ', 'Résultat net de l’exercice (bénéfice + ou perte −)', 'Net result for the year', [], { result: true }),
  L('CL', 'Subventions d’investissement', 'Investment grants', ['14']),
  L('CM', 'Provisions réglementées', 'Regulated provisions', ['15']),
  L('CX', 'Autres capitaux propres', 'Other equity', ['10']),
  T('CP', 'TOTAL CAPITAUX PROPRES ET RESSOURCES ASSIMILÉES', 'TOTAL EQUITY', ['CA', 'CB', 'CD', 'CE', 'CF', 'CG', 'CH', 'CJ', 'CL', 'CM', 'CX']),
  L('DA', 'Emprunts et dettes financières diverses', 'Borrowings', ['16', '18']),
  L('DB', 'Dettes de location-acquisition', 'Lease liabilities', ['17']),
  L('DC', 'Provisions pour risques et charges', 'Provisions for risks and charges', ['19']),
  T('DD', 'TOTAL DETTES FINANCIÈRES ET RESSOURCES ASSIMILÉES', 'TOTAL FINANCIAL DEBTS', ['DA', 'DB', 'DC']),
  T('DF', 'TOTAL RESSOURCES STABLES', 'TOTAL LONG-TERM FUNDS', ['CP', 'DD']),
  L('DH', 'Dettes circulantes HAO', 'Non-operating current liabilities', ['481', '482', '483', '484', '485', '488'], { side: 'credit' }),
  L('DI', 'Clients, avances reçues', 'Advances from families', ['41'], { side: 'credit' }),
  L('DJ', 'Fournisseurs d’exploitation', 'Trade payables', ['40'], { side: 'credit' }),
  L('DK', 'Dettes fiscales et sociales', 'Tax and social liabilities', ['42', '43', '44'], { side: 'credit' }),
  L('DM', 'Autres dettes', 'Other liabilities', ['45', '46', '47', '48'], { side: 'credit' }),
  L('DN', 'Provisions pour risques à court terme', 'Short-term provisions', ['499']),
  T('DP', 'TOTAL PASSIF CIRCULANT', 'TOTAL CURRENT LIABILITIES', ['DH', 'DI', 'DJ', 'DK', 'DM', 'DN']),
  L('DQ', 'Banques, crédits d’escompte', 'Discount credits', ['564', '565'], { side: 'credit' }),
  L('DR', 'Banques, établissements financiers et crédits de trésorerie', 'Bank overdrafts', ['50', '51', '52', '53', '54', '55', '56', '57', '58'], { side: 'credit' }),
  T('DT', 'TOTAL TRÉSORERIE-PASSIF', 'TOTAL CASH (LIABILITIES)', ['DQ', 'DR']),
  L('DV', 'Écart de conversion-Passif', 'Translation difference (liabilities)', ['479']),
  T('DZ', 'TOTAL GÉNÉRAL', 'GRAND TOTAL', ['DF', 'DP', 'DT', 'DV']),
];

/** Depreciation / impairment accounts that reduce an asset line: 2845 → 2845 (28) and 2945 (29), 41 → 491, 3 → 39 */
const contraOf = (p) => (p[0] === '2' ? [`28${p.slice(1)}`, `29${p.slice(1)}`] : ['3', '4', '5'].includes(p[0]) ? [`${p[0]}9${p.slice(1)}`] : []);

/** Candidate (prefix → line) list for one side, longest prefix first */
function candidates() {
  const out = [];
  for (const l of ACTIF.filter((x) => x.prefixes)) {
    for (const p of l.prefixes) {
      out.push({ prefix: p, ref: l.ref, part: 'actif', role: 'gross', side: l.side });
      for (const c of contraOf(p)) out.push({ prefix: c, ref: l.ref, part: 'actif', role: 'contra' });
    }
  }
  for (const l of PASSIF.filter((x) => x.prefixes)) for (const p of l.prefixes) out.push({ prefix: p, ref: l.ref, part: 'passif', role: 'gross', side: l.side });
  return out.sort((a, b) => b.prefix.length - a.prefix.length);
}
const CANDIDATES = candidates();

/** Balances at `to` for the fiscal year (carry-forward included), by account and third party */
async function balancesAt(fy, to) {
  const { rows } = await query(`
    SELECT l.account_code AS code, l.third_party_id AS tp, SUM(l.debit - l.credit)::float AS balance
    FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
    WHERE e.status = 'posted' AND e.fiscal_year_id = $1 AND e.entry_date <= $2
    GROUP BY l.account_code, l.third_party_id HAVING SUM(l.debit - l.credit) <> 0`, [fy.id, to]);
  return rows;
}

function computeBalanceSheet(rows) {
  const actif = new Map(ACTIF.map((l) => [l.ref, { gross: 0, contra: 0 }]));
  const passif = new Map(PASSIF.map((l) => [l.ref, 0]));
  const unmapped = new Map();
  let result = 0;
  for (const r of rows) {
    const cls = r.code[0];
    if (['6', '7', '8'].includes(cls)) { result -= r.balance; continue; }
    if (cls === '9') continue;
    const sign = r.balance > 0 ? 'debit' : 'credit';
    const c = CANDIDATES.find((x) => r.code.startsWith(x.prefix) && (!x.side || x.side === sign));
    if (!c) { unmapped.set(r.code, (unmapped.get(r.code) ?? 0) + r.balance); continue; }
    if (c.part === 'actif') actif.get(c.ref)[c.role] += c.role === 'gross' ? r.balance : -r.balance;
    else passif.set(c.ref, passif.get(c.ref) - r.balance);
  }
  passif.set('CJ', result);
  const totals = (spec, get, set) => { for (const l of spec) if (l.sum) set(l.ref, l.sum.map(get)); };
  totals(ACTIF, (ref) => actif.get(ref), (ref, parts) => actif.set(ref, parts.reduce((a, p) => ({ gross: a.gross + p.gross, contra: a.contra + p.contra }), { gross: 0, contra: 0 })));
  totals(PASSIF, (ref) => passif.get(ref), (ref, parts) => passif.set(ref, parts.reduce((a, b) => a + b, 0)));
  return { actif, passif, result, unmapped };
}

// ---------- Compte de résultat ----------

const CR = [
  L('TA', 'Ventes de marchandises (boutique)', 'Sales of goods (shop)', ['701']),
  L('RA', 'Achats de marchandises', 'Purchases of goods', ['601']),
  L('RB', 'Variation de stocks de marchandises', 'Change in inventories of goods', ['6031']),
  T('XA', 'MARGE COMMERCIALE', 'GROSS MARGIN ON GOODS', ['TA', 'RA', 'RB']),
  L('TB', 'Ventes de produits fabriqués', 'Sales of manufactured goods', ['702', '703', '704']),
  L('TC', 'Travaux, services vendus (scolarité et frais)', 'Services sold (tuition and fees)', ['705', '706']),
  L('TD', 'Produits accessoires', 'Ancillary income', ['707', '70']),
  T('XB', 'CHIFFRE D’AFFAIRES', 'REVENUE', ['TA', 'TB', 'TC', 'TD']),
  L('TE', 'Production stockée (ou déstockage)', 'Change in work in progress', ['73']),
  L('TF', 'Production immobilisée', 'Capitalised production', ['72']),
  L('TG', 'Subventions d’exploitation', 'Operating grants', ['71']),
  L('TH', 'Autres produits', 'Other income', ['75', '7']),
  L('TI', 'Transferts de charges d’exploitation', 'Operating cost transfers', ['781', '78']),
  L('RC', 'Achats de matières premières et fournitures liées', 'Purchases of raw materials', ['602']),
  L('RD', 'Variation de stocks de matières premières', 'Change in raw materials', ['6032']),
  L('RE', 'Autres achats', 'Other purchases', ['604', '605', '606', '608', '609', '60']),
  L('RF', 'Variation de stocks d’autres approvisionnements', 'Change in other supplies', ['6033']),
  L('RG', 'Transports', 'Transport', ['61']),
  L('RH', 'Services extérieurs', 'External services', ['62', '63']),
  L('RI', 'Impôts et taxes', 'Taxes and duties', ['64']),
  L('RJ', 'Autres charges', 'Other expenses', ['65', '6']),
  T('XC', 'VALEUR AJOUTÉE', 'VALUE ADDED', ['XA', 'TB', 'TC', 'TD', 'TE', 'TF', 'TG', 'TH', 'TI', 'RC', 'RD', 'RE', 'RF', 'RG', 'RH', 'RI', 'RJ']),
  L('RK', 'Charges de personnel', 'Staff costs', ['66']),
  T('XD', 'EXCÉDENT BRUT D’EXPLOITATION', 'EBITDA', ['XC', 'RK']),
  L('TJ', 'Reprises d’amortissements, provisions et dépréciations', 'Reversals of depreciation and provisions', ['791', '798', '799', '79']),
  L('RL', 'Dotations aux amortissements, provisions et dépréciations', 'Depreciation and provisions', ['681', '691', '68', '69']),
  T('XE', 'RÉSULTAT D’EXPLOITATION', 'OPERATING RESULT', ['XD', 'TJ', 'RL']),
  L('TK', 'Revenus financiers et assimilés', 'Financial income', ['77']),
  L('TL', 'Reprises de provisions et dépréciations financières', 'Reversals of financial provisions', ['797']),
  L('TM', 'Transferts de charges financières', 'Financial cost transfers', ['787']),
  L('RM', 'Frais financiers et charges assimilées', 'Financial expenses', ['67']),
  L('RN', 'Dotations aux provisions et dépréciations financières', 'Financial provisions', ['697']),
  T('XF', 'RÉSULTAT FINANCIER', 'FINANCIAL RESULT', ['TK', 'TL', 'TM', 'RM', 'RN']),
  T('XG', 'RÉSULTAT DES ACTIVITÉS ORDINAIRES', 'RESULT FROM ORDINARY ACTIVITIES', ['XE', 'XF']),
  L('TN', 'Produits des cessions d’immobilisations', 'Proceeds of asset disposals', ['82']),
  L('TO', 'Autres produits HAO', 'Other non-operating income', ['84', '86', '88']),
  L('RO', 'Valeurs comptables des cessions d’immobilisations', 'Carrying amount of assets disposed of', ['81']),
  L('RP', 'Autres charges HAO', 'Other non-operating expenses', ['83', '85', '8']),
  T('XH', 'RÉSULTAT HORS ACTIVITÉS ORDINAIRES', 'NON-OPERATING RESULT', ['TN', 'TO', 'RO', 'RP']),
  L('RQ', 'Participation des travailleurs', 'Employee profit-sharing', ['87']),
  L('RS', 'Impôts sur le résultat', 'Income tax', ['89']),
  T('XI', 'RÉSULTAT NET', 'NET RESULT', ['XG', 'XH', 'RQ', 'RS']),
];
const CR_CANDIDATES = CR.filter((l) => l.prefixes).flatMap((l) => l.prefixes.map((p) => ({ prefix: p, ref: l.ref })))
  .sort((a, b) => b.prefix.length - a.prefix.length);

/** Every line is signed as its effect on the result (income +, expense −), so totals are plain sums */
function computeIncome(rows) {
  const out = new Map(CR.map((l) => [l.ref, 0]));
  for (const r of rows) {
    if (!['6', '7', '8'].includes(r.code[0])) continue;
    const c = CR_CANDIDATES.find((x) => r.code.startsWith(x.prefix));
    out.set(c.ref, out.get(c.ref) - r.balance);
  }
  for (const l of CR) if (l.sum) out.set(l.ref, l.sum.reduce((s, ref) => s + out.get(ref), 0));
  return out;
}

// ---------- Tableau des flux de trésorerie ----------

const TFT = [
  ['ZA', 'Trésorerie nette au 1er janvier (trésorerie actif − trésorerie passif)', 'Net cash at the start of the year'],
  ['FA', 'Capacité d’autofinancement globale (CAFG)', 'Cash flow from operations before working capital (CAFG)'],
  ['FB', 'Variation de l’actif circulant HAO', 'Change in non-operating current assets'],
  ['FC', 'Variation des stocks', 'Change in inventories'],
  ['FD', 'Variation des créances', 'Change in receivables'],
  ['FE', 'Variation du passif circulant', 'Change in current liabilities'],
  ['ZB', 'Flux de trésorerie provenant des activités opérationnelles', 'Cash flow from operating activities'],
  ['FF', 'Décaissements liés aux acquisitions d’immobilisations incorporelles', 'Purchases of intangible assets'],
  ['FG', 'Décaissements liés aux acquisitions d’immobilisations corporelles', 'Purchases of tangible assets'],
  ['FH', 'Décaissements liés aux acquisitions d’immobilisations financières', 'Purchases of financial assets'],
  ['FI', 'Encaissements liés aux cessions d’immobilisations incorporelles et corporelles', 'Proceeds of tangible and intangible asset disposals'],
  ['FJ', 'Encaissements liés aux cessions d’immobilisations financières', 'Proceeds of financial asset disposals'],
  ['ZC', 'Flux de trésorerie provenant des activités d’investissement', 'Cash flow from investing activities'],
  ['FK', 'Augmentations de capital par apports nouveaux', 'Capital contributions'],
  ['FL', 'Subventions d’investissement reçues', 'Investment grants received'],
  ['FM', 'Prélèvements sur le capital', 'Capital withdrawals'],
  ['FN', 'Dividendes versés', 'Dividends paid'],
  ['ZD', 'Flux de trésorerie provenant des capitaux propres', 'Cash flow from equity'],
  ['FO', 'Emprunts', 'New borrowings'],
  ['FP', 'Autres dettes financières', 'Other financial debts'],
  ['FQ', 'Remboursements des emprunts et autres dettes financières', 'Repayments of borrowings'],
  ['ZE', 'Flux de trésorerie provenant des capitaux étrangers', 'Cash flow from debt'],
  ['ZF', 'Flux de trésorerie provenant des activités de financement', 'Cash flow from financing activities'],
  ['ZG', 'VARIATION DE LA TRÉSORERIE NETTE DE LA PÉRIODE', 'NET CHANGE IN CASH'],
  ['ZH', 'Trésorerie nette au 31 décembre', 'Net cash at the end of the year'],
];
const NON_CASH_PL = ['68', '69', '79', '81', '82', '85', '86'];
const starts = (code, list) => list.some((p) => code.startsWith(p));

/**
 * Indirect method, every figure signed as its effect on cash. Each non-treasury account movement lands in one line,
 * so ZA + ZG always equals the treasury in the books (ZH): what is left after the named flows (provisions, internal
 * reclassifications…) is shown in FE and reported as `other`.
 */
async function computeCashFlow(fy, to) {
  const { rows } = await query(`
    SELECT l.account_code AS code,
           COALESCE(SUM(l.debit) FILTER (WHERE COALESCE(e.source_type, '') <> 'carry_forward'), 0)::float AS debit,
           COALESCE(SUM(l.credit) FILTER (WHERE COALESCE(e.source_type, '') <> 'carry_forward'), 0)::float AS credit,
           COALESCE(SUM(l.debit - l.credit) FILTER (WHERE e.source_type = 'carry_forward'), 0)::float AS opening,
           SUM(l.debit - l.credit)::float AS closing
    FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
    WHERE e.status = 'posted' AND e.fiscal_year_id = $1 AND e.entry_date <= $2 GROUP BY l.account_code`, [fy.id, to]);
  const f = Object.fromEntries(TFT.map(([ref]) => [ref, 0]));
  let za = 0; let zh = 0;
  for (const r of rows) {
    const m = r.debit - r.credit;
    const c = r.code;
    if (c[0] === '5') { za += r.opening; zh += r.closing; continue; }
    if (c[0] === '9') continue;
    if ('678'.includes(c[0])) { if (!starts(c, NON_CASH_PL)) f.FA -= m; if (c.startsWith('82')) f.FI -= m; if (c.startsWith('81')) f.FI -= m; continue; }
    if (c[0] === '3') { f.FC -= m; continue; }
    if (c.startsWith('488')) { f.FB -= m; continue; }
    if (c.startsWith('485')) { f.FI -= m; continue; }
    if (starts(c, ['481', '482', '483', '484'])) { f.FG -= m; continue; }
    if (c.startsWith('465')) { f.FN -= m; continue; }
    if (c[0] === '4') { if (r.closing >= 0) f.FD -= m; else f.FE -= m; continue; }
    if (c.startsWith('21')) { f.FF -= r.debit; f.FI += r.credit; continue; }
    if (starts(c, ['22', '23', '24', '25'])) { f.FG -= r.debit; f.FI += r.credit; continue; }
    if (starts(c, ['26', '27'])) { f.FH -= r.debit; f.FJ += r.credit; continue; }
    if (starts(c, ['28', '29'])) { f.FI -= r.debit; continue; }   // depreciation written off on disposal (credits: dotations, non-cash)
    if (starts(c, ['101', '102', '103', '104', '105'])) { f.FK -= m; continue; }
    if (c.startsWith('14')) { f.FL -= m; continue; }
    if (starts(c, ['108', '109'])) { f.FM -= m; continue; }
    if (c.startsWith('16')) { f.FO += r.credit; f.FQ -= r.debit; continue; }
    if (starts(c, ['17', '18'])) { f.FP += r.credit; f.FQ -= r.debit; continue; }
  }
  f.ZA = za;
  const named = ['FA', 'FB', 'FC', 'FD', 'FE', 'FF', 'FG', 'FH', 'FI', 'FJ', 'FK', 'FL', 'FM', 'FN', 'FO', 'FP', 'FQ'].reduce((s, k) => s + f[k], 0);
  const other = Math.round(zh - za - named);
  f.FE += other;
  f.ZB = f.FA + f.FB + f.FC + f.FD + f.FE;
  f.ZC = f.FF + f.FG + f.FH + f.FI + f.FJ;
  f.ZD = f.FK + f.FL + f.FM + f.FN;
  f.ZE = f.FO + f.FP + f.FQ;
  f.ZF = f.ZD + f.ZE;
  f.ZG = f.ZB + f.ZC + f.ZF;
  f.ZH = f.ZA + f.ZG;
  return { values: f, other, closing_in_books: zh };
}

// ---------- Fiscal years and assembling ----------

async function years(q) {
  const fy = await fiscalYear(q.fiscal_year_id);
  const to = q.to && isDate(q.to) && q.to >= fy.start_date && q.to <= fy.end_date ? q.to : fy.end_date;
  const { rows: [prev] } = await query('SELECT * FROM accounting_fiscal_years WHERE end_date < $1 ORDER BY end_date DESC LIMIT 1', [fy.start_date]);
  return { fy, to, prev: prev ?? null };
}

const round = (n) => Math.round(n);

export async function balanceSheet(q = {}) {
  const { fy, to, prev } = await years(q);
  const n = computeBalanceSheet(await balancesAt(fy, to));
  const p = prev ? computeBalanceSheet(await balancesAt(prev, prev.end_date)) : null;
  const actif = ACTIF.map((l) => {
    const v = n.actif.get(l.ref);
    const pv = p?.actif.get(l.ref);
    return { ref: l.ref, label: l.fr, label_en: l.en, total: !!l.sum, gross: round(v.gross), depreciation: round(v.contra), net: round(v.gross - v.contra),
      previous: pv ? round(pv.gross - pv.contra) : null };
  });
  const passif = PASSIF.map((l) => ({ ref: l.ref, label: l.fr, label_en: l.en, total: !!l.sum, net: round(n.passif.get(l.ref)),
    previous: p ? round(p.passif.get(l.ref)) : null }));
  const totalActif = actif.find((l) => l.ref === 'BZ').net;
  const totalPassif = passif.find((l) => l.ref === 'DZ').net;
  return { fiscal_year: fy, to, previous_year: prev, actif, passif, balanced: totalActif === totalPassif, difference: totalActif - totalPassif,
    unmapped: [...n.unmapped].map(([code, balance]) => ({ code, balance })) };
}

export async function incomeStatement(q = {}) {
  const { fy, to, prev } = await years(q);
  const n = computeIncome(await balancesAt(fy, to));
  const p = prev ? computeIncome(await balancesAt(prev, prev.end_date)) : null;
  return { fiscal_year: fy, to, previous_year: prev,
    lines: CR.map((l) => ({ ref: l.ref, label: l.fr, label_en: l.en, total: !!l.sum, amount: round(n.get(l.ref)), previous: p ? round(p.get(l.ref)) : null })) };
}

export async function cashFlow(q = {}) {
  const { fy, to, prev } = await years(q);
  const n = await computeCashFlow(fy, to);
  const p = prev ? await computeCashFlow(prev, prev.end_date) : null;
  return { fiscal_year: fy, to, previous_year: prev, other: n.other, closing_in_books: round(n.closing_in_books), ties: round(n.values.ZH) === round(n.closing_in_books),
    lines: TFT.map(([ref, fr, en]) => ({ ref, label: fr, label_en: en, total: ref[0] === 'Z', amount: round(n.values[ref]), previous: p ? round(p.values[ref]) : null })) };
}

// ---------- Système minimal de trésorerie ----------

const SMT_IN = [['41', 'students'], ['706', 'fees'], ['70', 'sales'], ['71', 'grants'], ['7', 'other_income'], ['10', 'contributions'], ['16', 'loans']];
const SMT_OUT = [['40', 'suppliers'], ['481', 'investments'], ['2', 'investments'], ['42', 'staff'], ['66', 'staff'], ['43', 'social'], ['44', 'taxes'],
  ['64', 'taxes'], ['60', 'purchases'], ['61', 'services'], ['62', 'services'], ['63', 'services'], ['6', 'other_expenses'], ['16', 'repayments']];
const pick = (map, code) => [...map].sort((a, b) => b[0].length - a[0].length).find(([p]) => code.startsWith(p))?.[1] ?? 'other';

/** Receipts and payments by nature (état des recettes et des dépenses), from the counterpart of each treasury movement */
export async function minimalCash(q = {}) {
  const { fy, to } = await years(q);
  const from = q.from && isDate(q.from) ? q.from : fy.start_date;
  const { rows } = await query(`
    SELECT l.entry_id, l.account_code, l.debit, l.credit FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
    WHERE e.status = 'posted' AND COALESCE(e.source_type, '') <> 'carry_forward' AND e.entry_date >= $1 AND e.entry_date <= $2
      AND EXISTS (SELECT 1 FROM accounting_lines x WHERE x.entry_id = e.id AND x.account_code LIKE '5%')
    ORDER BY l.entry_id`, [from, to]);
  const entries = new Map();
  for (const r of rows) entries.set(r.entry_id, [...(entries.get(r.entry_id) ?? []), r]);
  const receipts = {};
  const payments = {};
  for (const lines of entries.values()) {
    const cash = lines.filter((l) => l.account_code[0] === '5');
    const others = lines.filter((l) => l.account_code[0] !== '5');
    const net = cash.reduce((s, l) => s + l.debit - l.credit, 0);
    if (!net || !others.length) continue;              // internal transfer between treasury accounts
    const weight = others.reduce((s, l) => s + Math.abs(l.debit - l.credit), 0);
    for (const o of others) {
      const share = (net * Math.abs(o.debit - o.credit)) / weight;
      if (net > 0) receipts[pick(SMT_IN, o.account_code)] = (receipts[pick(SMT_IN, o.account_code)] ?? 0) + share;
      else payments[pick(SMT_OUT, o.account_code)] = (payments[pick(SMT_OUT, o.account_code)] ?? 0) - share;
    }
  }
  const { rows: [open] } = await query(`SELECT COALESCE(SUM(l.debit - l.credit), 0)::float AS amount FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id
                                        WHERE e.status = 'posted' AND l.account_code LIKE '5%' AND e.fiscal_year_id = $1
                                          AND (e.entry_date < $2 OR e.source_type = 'carry_forward')`, [fy.id, from]);
  const fix = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round(v)]));
  const tr = Object.values(receipts).reduce((a, b) => a + b, 0);
  const tp = Object.values(payments).reduce((a, b) => a + b, 0);
  return { fiscal_year: fy, from, to, opening: round(open.amount), receipts: fix(receipts), payments: fix(payments),
    total_receipts: round(tr), total_payments: round(tp), closing: round(open.amount + tr - tp) };
}

// ---------- Notes ----------

export async function notes(q = {}) {
  const { fy, to } = await years(q);
  const sumBy = async (sql, params) => (await query(sql, params)).rows;
  const assets = await sumBy(`
    SELECT substr(a.account_code, 1, 2) AS group_code,
           SUM(CASE WHEN a.acquisition_date < $1 THEN a.cost ELSE 0 END)::float AS gross_opening,
           SUM(CASE WHEN a.acquisition_date >= $1 AND a.acquisition_date <= $2 THEN a.cost ELSE 0 END)::float AS acquisitions,
           SUM(CASE WHEN a.status = 'disposed' AND a.disposed_at >= $1 AND a.disposed_at <= $2 THEN a.cost ELSE 0 END)::float AS disposals,
           SUM(CASE WHEN a.acquisition_date <= $2 AND (a.status = 'active' OR a.disposed_at > $2) THEN a.cost ELSE 0 END)::float AS gross_closing,
           COUNT(*)::int AS assets
    FROM accounting_assets a GROUP BY 1 ORDER BY 1`, [fy.start_date, to]);
  const movement = async (prefix) => sumBy(`
    SELECT l.account_code AS code, a.label, a.label_en, SUM(l.debit - l.credit)::float AS balance
    FROM accounting_lines l JOIN accounting_entries e ON e.id = l.entry_id JOIN accounting_accounts a ON a.code = l.account_code
    WHERE e.status = 'posted' AND e.fiscal_year_id = $1 AND e.entry_date <= $2 AND l.account_code LIKE $3
    GROUP BY l.account_code, a.label, a.label_en HAVING SUM(l.debit - l.credit) <> 0 ORDER BY 1`, [fy.id, to, `${prefix}%`]);
  const { rows: [staff] } = await query(`SELECT COUNT(DISTINCT p.employee_id)::int AS employees, COALESCE(SUM(p.gross), 0)::float AS gross
                                         FROM accounting_payslips p JOIN accounting_payroll_runs r ON r.id = p.run_id
                                         WHERE r.status <> 'draft' AND r.period >= $1 AND r.period <= $2`, [fy.start_date.slice(0, 7), to.slice(0, 7)]);
  return {
    fiscal_year: fy, to,
    fixed_assets: assets,
    revenue: (await movement('7')).map((r) => ({ ...r, amount: -r.balance })),
    staff_costs: { accounts: (await movement('66')).map((r) => ({ ...r, amount: r.balance })), employees: staff.employees, gross_pay: staff.gross },
    receivables: (await movement('41')).concat(await movement('49')),
    tax_and_social: (await movement('42')).concat(await movement('43'), await movement('44')).map((r) => ({ ...r, amount: -r.balance })),
    treasury: await movement('5'),
  };
}

// ---------- DSF export ----------

/** Excel workbook with the statements and the trial balance, REF codes in the first column, N and N-1 */
export async function dsfWorkbook(q = {}) {
  const s = await getSettings();
  const [bs, is, cf, tb] = await Promise.all([balanceSheet(q), incomeStatement(q), cashFlow(q), trialBalance({ fiscal_year_id: q.fiscal_year_id })]);
  const wb = new ExcelJS.Workbook();
  wb.creator = s['school.name'];
  const money = '#,##0;[Red]-#,##0';
  const sheet = (name, columns, rows) => {
    const ws = wb.addWorksheet(name);
    ws.columns = columns;
    ws.getRow(1).font = { bold: true };
    for (const r of rows) {
      const row = ws.addRow(r);
      if (r.total) row.font = { bold: true };
    }
    columns.forEach((c, i) => { if (c.money) ws.getColumn(i + 1).numFmt = money; });
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    return ws;
  };
  const id = wb.addWorksheet('Identification');
  [['Dénomination', s['school.name']], ['Forme juridique', s['school.legal_form']], ['NIU', s['school.niu']], ['RCCM', s['school.rccm']],
    ['Adresse', `${s['school.address']} ${s['school.city']}`.trim()], ['Pays', s['school.country']], ['Exercice', bs.fiscal_year.code],
    ['Du', bs.fiscal_year.start_date], ['Au', bs.to], ['Système', s['accounting.system'] === 'smt' ? 'Système minimal de trésorerie' : 'Système normal'],
    ['Monnaie', s['accounting.currency']], ['Bilan équilibré', bs.balanced ? 'Oui' : `Non (écart ${bs.difference})`]].forEach((r) => id.addRow(r));
  id.getColumn(1).width = 22; id.getColumn(1).font = { bold: true }; id.getColumn(2).width = 50;
  sheet('Bilan Actif', [{ header: 'REF', key: 'ref', width: 6 }, { header: 'ACTIF', key: 'label', width: 60 }, { header: 'Brut', key: 'gross', width: 16, money: true },
    { header: 'Amort. / Dépréc.', key: 'depreciation', width: 16, money: true }, { header: 'Net N', key: 'net', width: 16, money: true },
    { header: 'Net N-1', key: 'previous', width: 16, money: true }], bs.actif);
  sheet('Bilan Passif', [{ header: 'REF', key: 'ref', width: 6 }, { header: 'PASSIF', key: 'label', width: 60 }, { header: 'N', key: 'net', width: 16, money: true },
    { header: 'N-1', key: 'previous', width: 16, money: true }], bs.passif);
  sheet('Compte de résultat', [{ header: 'REF', key: 'ref', width: 6 }, { header: 'LIBELLÉS', key: 'label', width: 60 }, { header: 'N', key: 'amount', width: 16, money: true },
    { header: 'N-1', key: 'previous', width: 16, money: true }], is.lines);
  sheet('TFT', [{ header: 'REF', key: 'ref', width: 6 }, { header: 'LIBELLÉS', key: 'label', width: 70 }, { header: 'N', key: 'amount', width: 16, money: true },
    { header: 'N-1', key: 'previous', width: 16, money: true }], cf.lines);
  sheet('Balance', [{ header: 'Compte', key: 'code', width: 12 }, { header: 'Intitulé', key: 'label', width: 50 },
    { header: 'Solde début débit', key: 'opening_debit', width: 16, money: true }, { header: 'Solde début crédit', key: 'opening_credit', width: 16, money: true },
    { header: 'Mouvements débit', key: 'debit', width: 16, money: true }, { header: 'Mouvements crédit', key: 'credit', width: 16, money: true },
    { header: 'Solde fin débit', key: 'closing_debit', width: 16, money: true }, { header: 'Solde fin crédit', key: 'closing_credit', width: 16, money: true }],
  [...tb.rows, { code: 'TOTAL', label: '', ...tb.totals, total: true }]);
  return { buffer: await wb.xlsx.writeBuffer(), filename: `DSF_${bs.fiscal_year.code}.xlsx` };
}
