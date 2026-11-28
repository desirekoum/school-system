/**
 * In-process domain events (modular monolith): a module announces what happened ("payment.changed"),
 * other modules react, without the first one knowing they exist. Finance never imports accounting.
 *
 * Handlers run synchronously INSIDE the caller's database transaction (they receive its client):
 * the payment and its journal entry are committed together, or not at all.
 * With the accounting module off, nobody listens and emit() does nothing.
 *
 * Events:  registration.changed {id} · registration.fee_reset {id} · payment.changed {id}
 *          sale.changed {id} · expense.changed {id}
 */
const handlers = new Map();

export function on(event, fn) {
  if (!handlers.has(event)) handlers.set(event, []);
  handlers.get(event).push(fn);
}

export async function emit(client, event, payload) {
  for (const fn of handlers.get(event) ?? []) await fn(client, payload);
}

export const listenerCount = (event) => handlers.get(event)?.length ?? 0;
