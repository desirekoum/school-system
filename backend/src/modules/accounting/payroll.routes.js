import { Router } from 'express';
import { paginatedList, fullList } from '../../db/paginate.js';
import { actor, today } from './engine.js';
import { query } from '../../db/pool.js';
import {
  EMPLOYEES, saveEmployee, importTeachers, teachingHours, listRuns, getRun, createRun, recomputeRun, deleteRun, validateRun, payRun,
  getPayslip, payrollCountries,
} from './payroll.service.js';

const router = Router();

router.get('/countries', (req, res) => res.json(payrollCountries()));
router.get('/employees', async (req, res) => res.json(req.query.page === undefined ? await fullList(req.query, EMPLOYEES) : await paginatedList(req.query, EMPLOYEES)));
router.post('/employees', async (req, res) => res.status(201).json(await saveEmployee(null, req.body, actor(req))));
router.put('/employees/:id', async (req, res) => res.json(await saveEmployee(req.params.id, req.body, actor(req))));
router.post('/employees/import-teachers', async (req, res) => res.json(await importTeachers(actor(req))));
router.get('/hours', async (req, res) => {
  const period = /^\d{4}-\d{2}$/.test(req.query.period ?? '') ? req.query.period : today().slice(0, 7);
  res.json(Object.fromEntries(await teachingHours({ query }, period)));
});

router.get('/runs', async (req, res) => res.json(await listRuns()));
router.get('/runs/:id', async (req, res) => res.json(await getRun(req.params.id)));
router.post('/runs', async (req, res) => res.status(201).json(await createRun(req.body, actor(req))));
router.post('/runs/:id/recompute', async (req, res) => res.json(await recomputeRun(req.params.id, req.body, actor(req))));
router.post('/runs/:id/validate', async (req, res) => res.json(await validateRun(req.params.id, actor(req))));
router.post('/runs/:id/pay', async (req, res) => res.json(await payRun(req.params.id, req.body, actor(req))));
router.delete('/runs/:id', async (req, res) => { await deleteRun(req.params.id, actor(req)); res.status(204).end(); });
router.get('/payslips/:id', async (req, res) => res.json(await getPayslip(req.params.id)));

export default router;
