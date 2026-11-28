import 'dotenv/config';

/**
 * Editions = sets of optional modules, switched on in .env. One codebase, two products:
 *   EDITION=standard (default)  → students, grades, timetable, simple finance
 *   EDITION=ohada               → the same + the OHADA (SYSCOHADA révisé) accounting module
 * ACCOUNTING_ENABLED=true|false overrides the edition for that one module.
 *
 * Feature flags are read once at start-up: the backend mounts only the routes of enabled modules,
 * and /api/auth/me tells the Vue app which menus and pages to show.
 */
export const EDITIONS = {
  standard: { accounting: false },
  ohada: { accounting: true },
};

const edition = String(process.env.EDITION ?? 'standard').trim().toLowerCase();
const base = EDITIONS[edition] ?? EDITIONS.standard;
const flag = String(process.env.ACCOUNTING_ENABLED ?? '').trim().toLowerCase();

export const features = Object.freeze({
  ...base,
  ...(flag && { accounting: ['true', '1', 'yes', 'on'].includes(flag) }),
});

export const isEnabled = (feature) => !!features[feature];
export const editionName = features.accounting ? 'ohada' : 'standard';
