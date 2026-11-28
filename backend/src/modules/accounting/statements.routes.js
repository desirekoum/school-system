import { Router } from 'express';
import { query } from '../../db/pool.js';
import { actor, audit } from './engine.js';
import { balanceSheet, incomeStatement, cashFlow, minimalCash, notes, dsfWorkbook } from './statements.service.js';

const router = Router();
router.get('/statements/balance-sheet', async (req, res) => res.json(await balanceSheet(req.query)));
router.get('/statements/income', async (req, res) => res.json(await incomeStatement(req.query)));
router.get('/statements/cash-flow', async (req, res) => res.json(await cashFlow(req.query)));
router.get('/statements/smt', async (req, res) => res.json(await minimalCash(req.query)));
router.get('/statements/notes', async (req, res) => res.json(await notes(req.query)));
router.get('/exports/dsf', async (req, res) => {
  const { buffer, filename } = await dsfWorkbook(req.query);
  await audit({ query }, actor(req), 'export.dsf', 'export', null, { filename });
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(Buffer.from(buffer));
});
export default router;
