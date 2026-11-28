import { Router } from 'express';
import { paginatedList, fullList } from '../../db/paginate.js';
import { actor } from './engine.js';
import { ASSETS, getAsset, createAsset, updateAsset, deleteAsset, candidates, depreciationRun, disposeAsset } from './assets.service.js';

const router = Router();
router.get('/', async (req, res) => res.json(req.query.page === undefined ? await fullList(req.query, ASSETS) : await paginatedList(req.query, ASSETS)));
router.get('/candidates', async (req, res) => res.json(await candidates()));
router.get('/depreciation/:fyId', async (req, res) => res.json(await depreciationRun(req.params.fyId, { post: false })));
router.post('/depreciation/:fyId', async (req, res) => res.status(201).json(await depreciationRun(req.params.fyId, { post: true }, actor(req))));
router.get('/:id', async (req, res) => res.json(await getAsset(req.params.id)));
router.post('/', async (req, res) => res.status(201).json(await createAsset(req.body, actor(req))));
router.put('/:id', async (req, res) => res.json(await updateAsset(req.params.id, req.body, actor(req))));
router.delete('/:id', async (req, res) => { await deleteAsset(req.params.id, actor(req)); res.status(204).end(); });
router.post('/:id/dispose', async (req, res) => res.json(await disposeAsset(req.params.id, req.body, actor(req))));
export default router;
