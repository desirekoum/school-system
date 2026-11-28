import { Router } from 'express';
import { paginatedList, fullList, withDateRange } from '../../db/paginate.js';
import { actor } from './engine.js';
import {
  listFeeItems, saveFeeItem, deleteFeeItem, INVOICES, getInvoice, createInvoice, bulkInvoice, cancelInvoice,
  RECEIPTS, createReceipt, listDiscounts, addDiscount, removeDiscount, siblings, agedBalance, sendDunning, studentStatement,
} from './receivables.service.js';

const router = Router();
const list = (opts, column) => async (req, res) => {
  const o = withDateRange(req.query, opts, column);
  res.json(req.query.page === undefined ? await fullList(req.query, o) : await paginatedList(req.query, o));
};

router.get('/aged', async (req, res) => res.json(await agedBalance(req.query)));
router.get('/students/:id', async (req, res) => res.json(await studentStatement(req.params.id)));

router.get('/fee-items', async (req, res) => res.json(await listFeeItems()));
router.post('/fee-items', async (req, res) => res.status(201).json(await saveFeeItem(null, req.body, actor(req))));
router.put('/fee-items/:id', async (req, res) => res.json(await saveFeeItem(req.params.id, req.body, actor(req))));
router.delete('/fee-items/:id', async (req, res) => { await deleteFeeItem(req.params.id, actor(req)); res.status(204).end(); });

router.get('/invoices', list(INVOICES, 'i.issue_date'));
router.get('/invoices/:id', async (req, res) => res.json(await getInvoice(req.params.id)));
router.post('/invoices', async (req, res) => res.status(201).json(await createInvoice(req.body, actor(req))));
router.post('/invoices/bulk', async (req, res) => res.status(201).json(await bulkInvoice(req.body, actor(req))));
router.post('/invoices/:id/cancel', async (req, res) => res.json(await cancelInvoice(req.params.id, req.body.reason, actor(req))));

router.get('/receipts', list(RECEIPTS, 'r.received_at'));
router.post('/receipts', async (req, res) => res.status(201).json(await createReceipt(req.body, actor(req))));

router.get('/discounts', async (req, res) => res.json(await listDiscounts(req.query)));
router.post('/discounts', async (req, res) => res.status(201).json(await addDiscount(req.body, actor(req))));
router.delete('/discounts/:id', async (req, res) => { await removeDiscount(req.params.id, actor(req)); res.status(204).end(); });
router.get('/siblings', async (req, res) => res.json(await siblings(req.query.academic_year)));

router.post('/dunning', async (req, res) => res.json(await sendDunning(req.body, actor(req))));

export default router;
