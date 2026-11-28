import { isEnabled } from '../../config/editions.js';
import { addAccessRules } from '../../middleware/auth.js';
import { ACCOUNTING_ACCESS } from './access.js';
import { registerEventHandlers, syncAll } from './sync.service.js';
import { ensureSetup, tablesReady } from './setup.service.js';
import router from './accounting.routes.js';
import { state } from './state.js';

/**
 * Entry point of the OHADA accounting module (modular monolith): the rest of the app only calls
 * mountAccounting(app). Off (standard edition): no route, no event handler, no table is touched.
 */
export { state };

/** Answer of /api/accounting/* when the module is off (mounted before authentication: nothing to protect) */
export const accountingOff = (req, res) =>
  res.status(404).json({ error: 'The accounting module is off: set ACCOUNTING_ENABLED=true (or EDITION=ohada) in .env', code: 'MODULE_OFF' });

/** Mounts the API behind the app's authentication and access table. No-op when the module is off. */
export function mountAccounting(app) {
  if (!isEnabled('accounting')) return;
  addAccessRules(ACCOUNTING_ACCESS);
  registerEventHandlers();
  app.use('/api/accounting', (req, res, next) => {
    if (state.ready) return next();
    res.status(503).json({ error: state.error ?? 'Accounting is starting' });
  }, router);
}

/** Called once the server listens: checks the tables, seeds the chart, catches up on history */
export async function startAccounting() {
  if (!isEnabled('accounting')) return;
  if (!(await tablesReady())) {
    state.error = 'Accounting tables are missing: run "npm run migrate" in backend/ with ACCOUNTING_ENABLED=true';
    console.error(`[accounting] ${state.error}`);
    return;
  }
  await ensureSetup();
  state.ready = true;
  // Posts what happened while the module was off (or before it was installed). Non-blocking.
  syncAll().then((n) => {
    const total = Object.values(n).reduce((a, b) => a + b, 0);
    if (total) console.log(`[accounting] ${total} entries posted from existing operations`, n);
  }).catch((e) => console.error('[accounting] sync failed', e));
}
