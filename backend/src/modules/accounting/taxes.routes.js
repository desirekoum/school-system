import { Router } from 'express';
import { actor } from './engine.js';
import { computeDeclaration, listDeclarations, getDeclaration, declare, payDeclaration, taxCalendar } from './taxes.service.js';

const router = Router();
router.get('/calendar', async (req, res) => res.json(await taxCalendar()));
router.get('/preview', async (req, res) => res.json(await computeDeclaration(req.query.kind, req.query.period)));
router.get('/declarations', async (req, res) => res.json(await listDeclarations(req.query)));
router.get('/declarations/:id', async (req, res) => res.json(await getDeclaration(req.params.id)));
router.post('/declarations', async (req, res) => res.status(201).json(await declare(req.body, actor(req))));
router.post('/declarations/:id/pay', async (req, res) => res.json(await payDeclaration(req.params.id, req.body, actor(req))));
export default router;
