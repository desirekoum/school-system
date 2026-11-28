import { Router } from 'express';
import { query } from '../../db/pool.js';
import { HttpError } from '../../middleware/errors.js';
import { paginatedList, fullList, withDateRange } from '../../db/paginate.js';
import {
  tx, actor, audit, createEntry, postEntry, reverseEntry, getEntry, getSettings, invalidateSettings, isDate, lockBooks,
} from './engine.js';
import { CLASSES, DEFAULT_SETTINGS } from './chart.js';
import { can } from '../auth/roles.js';
import { syncAll, syncStatus } from './sync.service.js';
import { trialBalance, generalLedger, thirdPartyBalances, ENTRIES } from './ledger.service.js';
import { listFiscalYears, createFiscalYear, lockPeriod, closingCheck, closeFiscalYear, postDeferredIncome } from './closing.service.js';
import { AUDIT, parseAuditRows, verifyChain, fecExport } from './audit.service.js';
import { summary } from './summary.service.js';
import receivables from './receivables.routes.js';
import treasury from './treasury.routes.js';
import purchases from './purchases.routes.js';
import payroll from './payroll.routes.js';
import assets from './assets.routes.js';
import budgets from './budget.routes.js';
import statements from './statements.routes.js';
import taxes from './taxes.routes.js';

const router = Router();

router.get('/summary', async (req, res) => res.json(await summary()));

// ---------- Settings (school identity, account mapping) ----------
router.get('/settings', async (req, res) => res.json({ settings: await getSettings({ query }, { fresh: true }), defaults: DEFAULT_SETTINGS }));
router.put('/settings', async (req, res) => {
  const changes = Object.entries(req.body ?? {}).filter(([k]) => k in DEFAULT_SETTINGS || k === 'accounting.start_date');
  if (!changes.length) throw new HttpError(400, 'No known setting in the request');
  await tx(async (c) => {
    for (const [k, v] of changes) {
      // A mapped account must exist in the chart
      if (k.startsWith('account.') || k.startsWith('sale.') || k.startsWith('expense.')) {
        const { rowCount } = await c.query('SELECT 1 FROM accounting_accounts WHERE code = $1 AND is_active', [String(v)]);
        if (!rowCount) throw new HttpError(400, `${k}: account ${v} does not exist or is inactive`);
      }
      await c.query('INSERT INTO accounting_settings (name, value) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value', [k, String(v ?? '')]);
    }
    await audit(c, actor(req), 'settings.update', 'settings', null, Object.fromEntries(changes));
  });
  invalidateSettings();
  res.json({ settings: await getSettings({ query }, { fresh: true }) });
});

// ---------- Chart of accounts ----------
router.get('/accounts', async (req, res) => {
  const { rows } = await query(`
    SELECT a.*, (SELECT count(*)::int FROM accounting_lines l WHERE l.account_code = a.code) AS used
    FROM accounting_accounts a ORDER BY a.code`);
  res.json({ accounts: rows, classes: CLASSES });
});
router.post('/accounts', async (req, res) => {
  const { code, label, label_en, third_party_kind } = req.body;
  if (!/^[1-9]\d{1,11}$/.test(String(code ?? ''))) throw new HttpError(400, 'An account number has 2 to 12 digits and starts with its class (1-9)');
  if (!label?.trim()) throw new HttpError(400, 'Missing: label');
  // A sub-account goes under an existing account: 6052 → 605 → 60
  const { rows: [parent] } = await query(`SELECT code FROM accounting_accounts WHERE $1 LIKE code || '%' AND code <> $1 ORDER BY length(code) DESC LIMIT 1`, [code]);
  if (!parent && code.length > 2) throw new HttpError(400, `No parent account for ${code}: create ${code.slice(0, 2)} first`);
  const { rows: [a] } = await query(`INSERT INTO accounting_accounts (code, label, label_en, class, third_party_kind, is_custom)
                                     VALUES ($1, $2, $3, $4, $5, true) RETURNING *`, [code, label.trim(), label_en?.trim() || null, Number(code[0]), third_party_kind || null]);
  await audit({ query }, actor(req), 'account.create', 'account', a.id, { code, label });
  res.status(201).json(a);
});
router.put('/accounts/:code', async (req, res) => {
  const { label, label_en, is_active } = req.body;
  const { rows: [a] } = await query(`UPDATE accounting_accounts SET label = COALESCE($2, label), label_en = COALESCE($3, label_en),
                                     is_active = COALESCE($4, is_active) WHERE code = $1 RETURNING *`,
  [req.params.code, label?.trim() || null, label_en?.trim() || null, typeof is_active === 'boolean' ? is_active : null]);
  if (!a) throw new HttpError(404, 'Account not found');
  await audit({ query }, actor(req), 'account.update', 'account', a.id, req.body);
  res.json(a);
});
router.delete('/accounts/:code', async (req, res) => {
  const { rows: [a] } = await query('SELECT * FROM accounting_accounts WHERE code = $1', [req.params.code]);
  if (!a) throw new HttpError(404, 'Account not found');
  if (!a.is_custom) throw new HttpError(409, 'A SYSCOHADA account cannot be deleted: deactivate it instead');
  const { rowCount } = await query('SELECT 1 FROM accounting_lines WHERE account_code = $1 LIMIT 1', [a.code]);
  if (rowCount) throw new HttpError(409, 'This account has entries: deactivate it instead');
  await query('DELETE FROM accounting_accounts WHERE code = $1', [a.code]);
  await audit({ query }, actor(req), 'account.delete', 'account', a.id, { code: a.code });
  res.status(204).end();
});

router.get('/journals', async (req, res) => res.json((await query('SELECT * FROM accounting_journals ORDER BY code')).rows));

// ---------- Fiscal years, periods, closing ----------
router.get('/fiscal-years', async (req, res) => res.json(await listFiscalYears()));
router.post('/fiscal-years', async (req, res) => res.status(201).json(await createFiscalYear(req.body, actor(req))));
router.post('/fiscal-years/periods/:period/lock', async (req, res) => res.json(await lockPeriod(req.params.period, actor(req), true)));
router.delete('/fiscal-years/periods/:period/lock', async (req, res) => res.json(await lockPeriod(req.params.period, actor(req), false)));
router.get('/fiscal-years/:id/closing', async (req, res) => res.json(await closingCheck(req.params.id)));
router.post('/fiscal-years/:id/deferred-income', async (req, res) => res.status(201).json(await postDeferredIncome(req.params.id, req.body.amount, actor(req))));
router.post('/fiscal-years/:id/close', async (req, res) => res.json(await closeFiscalYear(req.params.id, actor(req))));

// ---------- Journal entries ----------
router.get('/entries', async (req, res) => {
  const opts = withDateRange(req.query, ENTRIES, 'e.entry_date');
  if (req.query.page === undefined) return res.json(await fullList(req.query, opts));
  res.json(await paginatedList(req.query, opts));
});
router.get('/entries/:id', async (req, res) => res.json(await getEntry(req.params.id)));

const entryBody = (b) => ({ journal: b.journal_code ?? b.journal, date: b.entry_date ?? b.date, label: b.label, reference: b.reference, lines: b.lines });

router.post('/entries', async (req, res) => {
  const post = req.body.post === true;
  if (post && !can(req.user, 'accounting:post')) throw new HttpError(403, 'Your role cannot post entries (needs accounting:post): save it as a draft');
  const who = actor(req);
  const id = await tx(async (c) => {
    const e = entryBody(req.body);
    const newId = await createEntry(c, { ...e, user: who, post, strict: true });
    await audit(c, who, post ? 'entry.create_posted' : 'entry.create_draft', 'entry', newId, { journal: e.journal, date: e.date, label: e.label });
    return newId;
  });
  res.status(201).json(await getEntry(id));
});

// A draft can be changed or deleted; a posted entry can't (reverse it)
router.put('/entries/:id', async (req, res) => {
  const who = actor(req);
  const id = await tx(async (c) => {
    await lockBooks(c);
    const { rows: [e] } = await c.query('SELECT * FROM accounting_entries WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!e) throw new HttpError(404, 'Entry not found');
    if (e.status !== 'draft') throw new HttpError(409, 'A posted entry cannot be changed: reverse it');
    await c.query('DELETE FROM accounting_entries WHERE id = $1', [e.id]);
    const newId = await createEntry(c, { ...entryBody({ journal_code: e.journal_code, entry_date: e.entry_date, label: e.label, reference: e.reference, ...req.body }), user: who, post: false, strict: true });
    await audit(c, who, 'entry.update_draft', 'entry', newId, { replaces: e.id });
    return newId;
  });
  res.json(await getEntry(id));
});
router.delete('/entries/:id', async (req, res) => {
  await tx(async (c) => {
    const { rows: [e] } = await c.query('SELECT * FROM accounting_entries WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!e) throw new HttpError(404, 'Entry not found');
    if (e.status !== 'draft') throw new HttpError(409, 'A posted entry cannot be deleted: reverse it');
    await c.query('DELETE FROM accounting_entries WHERE id = $1', [e.id]);
    await audit(c, actor(req), 'entry.delete_draft', 'entry', e.id, { label: e.label });
  });
  res.status(204).end();
});
router.post('/entries/:id/post', async (req, res) => {
  const who = actor(req);
  await tx(async (c) => {
    const number = await postEntry(c, req.params.id, who);
    await audit(c, who, 'entry.post', 'entry', Number(req.params.id), { number });
  });
  res.json(await getEntry(req.params.id));
});
router.post('/entries/:id/reverse', async (req, res) => {
  if (req.body.date && !isDate(req.body.date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
  const who = actor(req);
  const id = await tx(async (c) => {
    const newId = await reverseEntry(c, req.params.id, { date: req.body.date, user: who });
    await audit(c, who, 'entry.reverse', 'entry', Number(req.params.id), { reversal: newId, reason: req.body.reason ?? null });
    return newId;
  });
  res.status(201).json(await getEntry(id));
});

// ---------- Sync with the school operations ----------
router.get('/sync', async (req, res) => res.json(await syncStatus()));
router.post('/sync', async (req, res) => {
  const posted = await syncAll();
  await audit({ query }, actor(req), 'sync.run', 'sync', null, posted);
  res.json({ posted, ...(await syncStatus()) });
});

// ---------- Ledgers ----------
router.get('/trial-balance', async (req, res) => res.json(await trialBalance(req.query)));
router.get('/ledger', async (req, res) => res.json(await generalLedger(req.query)));
router.get('/third-parties', async (req, res) => res.json(await thirdPartyBalances(req.query)));

// ---------- Audit trail and exports ----------
router.get('/audit', async (req, res) => {
  const page = await paginatedList(req.query, withDateRange(req.query, AUDIT, 'at'));
  res.json({ ...page, data: parseAuditRows(page.data) });
});
router.get('/audit/verify', async (req, res) => res.json(await verifyChain()));
router.get('/exports/fec', async (req, res) => {
  const { filename, content } = await fecExport(req.query);
  await audit({ query }, actor(req), 'export.fec', 'export', null, { filename });
  res.set('Content-Type', 'text/plain; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(content);
});

router.use('/receivables', receivables);
router.use('/treasury', treasury);
router.use('/', purchases);
router.use('/payroll', payroll);
router.use('/assets', assets);
router.use('/budgets', budgets);
router.use('/', statements);
router.use('/taxes', taxes);

export default router;
