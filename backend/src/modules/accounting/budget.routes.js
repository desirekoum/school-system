import { Router } from 'express';
import { actor } from './engine.js';
import { listBudgets, budgetReport, createBudget, updateLines, fromActuals, approveBudget, deleteBudget, budgetAlerts } from './budget.service.js';

const router = Router();
router.get('/', async (req, res) => res.json(await listBudgets()));
router.get('/alerts', async (req, res) => res.json(await budgetAlerts()));
router.get('/:id', async (req, res) => res.json(await budgetReport(req.params.id)));
router.post('/', async (req, res) => res.status(201).json(await createBudget(req.body, actor(req))));
router.put('/:id/lines', async (req, res) => res.json(await updateLines(req.params.id, req.body.lines, actor(req))));
router.post('/:id/from-actuals', async (req, res) => res.json(await fromActuals(req.params.id, req.body, actor(req))));
router.post('/:id/approve', async (req, res) => res.json(await approveBudget(req.params.id, actor(req))));
router.delete('/:id', async (req, res) => { await deleteBudget(req.params.id, actor(req)); res.status(204).end(); });
export default router;
