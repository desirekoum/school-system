import { Router } from 'express';
import { actor } from './engine.js';
import {
  listAccounts, createAccount, updateAccount, transfer, listSessions, openSession, getSession, closeSession, DENOMINATIONS,
  listStatements, createStatement, getStatement, matchLine, autoMatch, bookLine,
} from './treasury.service.js';

const router = Router();

router.get('/accounts', async (req, res) => res.json(await listAccounts()));
router.post('/accounts', async (req, res) => res.status(201).json(await createAccount(req.body, actor(req))));
router.put('/accounts/:id', async (req, res) => res.json(await updateAccount(req.params.id, req.body, actor(req))));
router.post('/transfers', async (req, res) => res.status(201).json(await transfer(req.body, actor(req))));

router.get('/sessions', async (req, res) => res.json({ sessions: await listSessions(req.query), denominations: DENOMINATIONS }));
router.post('/sessions', async (req, res) => res.status(201).json(await openSession(req.body, actor(req))));
router.get('/sessions/:id', async (req, res) => res.json(await getSession(req.params.id)));
router.post('/sessions/:id/close', async (req, res) => res.json(await closeSession(req.params.id, req.body, actor(req))));

router.get('/statements', async (req, res) => res.json(await listStatements(req.query)));
router.post('/statements', async (req, res) => res.status(201).json(await createStatement(req.body, actor(req))));
router.get('/statements/:id', async (req, res) => res.json(await getStatement(req.params.id)));
router.post('/statements/:id/auto-match', async (req, res) => res.json(await autoMatch(req.params.id, actor(req))));
router.post('/statements/:id/match', async (req, res) => {
  await matchLine(req.params.id, req.body.statement_line_id, req.body.line_id, actor(req));
  res.json(await getStatement(req.params.id));
});
router.post('/statements/:id/book', async (req, res) => {
  await bookLine(req.params.id, req.body.statement_line_id, req.body, actor(req));
  res.json(await getStatement(req.params.id));
});

export default router;
