import { Router } from 'express';
import { paginatedList, fullList, withDateRange } from '../../db/paginate.js';
import { actor } from './engine.js';
import {
  listSuppliers, saveSupplier, ORDERS, getOrder, createOrder, decideOrder,
  INVOICES, getSupplierInvoice, createSupplierInvoice, approveSupplierInvoice, rejectSupplierInvoice, paySupplierInvoice,
} from './purchases.service.js';

const router = Router();
const list = (opts, column) => async (req, res) => {
  const o = withDateRange(req.query, opts, column);
  res.json(req.query.page === undefined ? await fullList(req.query, o) : await paginatedList(req.query, o));
};

router.get('/suppliers', async (req, res) => res.json(await listSuppliers()));
router.post('/suppliers', async (req, res) => res.status(201).json(await saveSupplier(null, req.body, actor(req))));
router.put('/suppliers/:id', async (req, res) => res.json(await saveSupplier(req.params.id, req.body, actor(req))));

router.get('/purchase-orders', list(ORDERS, 'o.order_date'));
router.get('/purchase-orders/:id', async (req, res) => res.json(await getOrder(req.params.id)));
router.post('/purchase-orders', async (req, res) => res.status(201).json(await createOrder(req.body, actor(req))));
router.post('/purchase-orders/:id/approve', async (req, res) => res.json(await decideOrder(req.params.id, 'approve', actor(req))));
router.post('/purchase-orders/:id/reject', async (req, res) => res.json(await decideOrder(req.params.id, 'reject', actor(req))));
router.post('/purchase-orders/:id/receive', async (req, res) => res.json(await decideOrder(req.params.id, 'receive', actor(req))));
router.post('/purchase-orders/:id/cancel', async (req, res) => res.json(await decideOrder(req.params.id, 'cancel', actor(req))));

router.get('/supplier-invoices', list(INVOICES, 'i.invoice_date'));
router.get('/supplier-invoices/:id', async (req, res) => res.json(await getSupplierInvoice(req.params.id)));
router.post('/supplier-invoices', async (req, res) => res.status(201).json(await createSupplierInvoice(req.body, actor(req))));
router.post('/supplier-invoices/:id/approve', async (req, res) => res.json(await approveSupplierInvoice(req.params.id, actor(req))));
router.post('/supplier-invoices/:id/reject', async (req, res) => res.json(await rejectSupplierInvoice(req.params.id, req.body.reason, actor(req))));
router.post('/supplier-invoices/:id/payments', async (req, res) => res.status(201).json(await paySupplierInvoice(req.params.id, req.body, actor(req))));

export default router;
