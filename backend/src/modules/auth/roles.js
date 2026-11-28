import { isEnabled } from '../../config/editions.js';

/**
 * Role-based access control (RBAC): a role is a named set of permissions.
 * Permissions are checked on the server for every request; the frontend only uses them to hide what you can't do.
 * Defined in code (not in the database) so every change goes through review and version control.
 */
export const PERMISSIONS = {
  'students:read': 'View students and guardians',
  'students:write': 'Create and edit students and guardians',
  'staff:read': 'View teachers (including salary data)',
  'staff:write': 'Create and edit teachers',
  'academics:read': 'View academic years, classes and courses',
  'academics:write': 'Manage academic years, classes, courses and assignments',
  'registrations:read': 'View registrations',
  'registrations:write': 'Register students, change registration status',
  'grades:read': 'View grades, results and report cards',
  'grades:write': 'Enter grades (teachers: only their own courses)',
  'promotions:manage': 'Promote a class at the end of the year (register its students for the next year)',
  'report-cards:print': 'Print the report cards of a whole class (homeroom teachers: only their own class)',
  'finance:read': 'View tuition accounts, payments and receipts',
  'payments:write': 'Record tuition payments',
  'payments:void': 'Void tuition payments',
  'plans:request': 'Request instalment plans',
  'plans:approve': 'Approve or reject instalment plans',
  'items:read': 'View the catalog of items for sale',
  'items:write': 'Manage the catalog and stock',
  'sales:read': 'View sales',
  'sales:write': 'Record sales',
  'sales:void': 'Void sales',
  'expenses:read': 'View expenses',
  'expenses:write': 'Record expenses and purchases',
  'expenses:void': 'Void expenses',
  'reports:read': 'View financial reports',
  'attendance:take': 'Take attendance during their own classes (teachers)',
  'attendance:read': 'View attendance reports for the whole school',
  'attendance:manage': 'Record or correct the attendance of any class and date',
  'users:manage': 'Manage user accounts and roles',
};

export const ROLES = {
  admin: {
    label: 'System administrator',
    description: 'Super user: every permission, manages user accounts and roles.',
    permissions: ['*'],
  },
  principal: {
    label: 'Principal',
    description: 'Runs the school: oversees academics and timetables, approves instalment plans, reads all reports.',
    permissions: ['students:read', 'staff:read', 'academics:read', 'academics:write', 'registrations:read',
      'grades:read', 'finance:read', 'plans:approve', 'items:read', 'sales:read', 'expenses:read', 'reports:read',
      'attendance:read', 'attendance:manage', 'report-cards:print', 'promotions:manage'],
  },
  registrar: {
    label: 'Registrar',
    description: 'Admissions and school life: student records, guardians, registrations and attendance.',
    permissions: ['students:read', 'students:write', 'staff:read', 'academics:read', 'registrations:read',
      'registrations:write', 'grades:read', 'finance:read', 'plans:request', 'attendance:read', 'attendance:manage',
      'report-cards:print', 'promotions:manage'],
  },
  bursar: {
    label: 'Bursar',
    description: 'Finance manager: payments, plans, catalog, sales, expenses, voids and reports.',
    permissions: ['students:read', 'academics:read', 'registrations:read', 'finance:read', 'payments:write',
      'payments:void', 'plans:request', 'plans:approve', 'items:read', 'items:write', 'sales:read', 'sales:write',
      'sales:void', 'expenses:read', 'expenses:write', 'expenses:void', 'reports:read'],
  },
  cashier: {
    label: 'Cashier',
    description: 'Front desk: takes tuition payments and sells items. Cannot void or see reports.',
    permissions: ['students:read', 'academics:read', 'registrations:read', 'finance:read', 'payments:write',
      'items:read', 'sales:read', 'sales:write'],
  },
  teacher: {
    label: 'Teacher',
    description: 'Enters grades and takes attendance for the courses they teach; reads classes, results and their attendance reports.',
    permissions: ['students:read', 'academics:read', 'grades:read', 'grades:write', 'attendance:take'],
  },
  homeroom: {
    label: 'Homeroom teacher',
    description: 'A teacher in charge of a class: everything a teacher does, plus printing the report cards of the class they are homeroom teacher of.',
    permissions: ['students:read', 'academics:read', 'grades:read', 'grades:write', 'attendance:take', 'report-cards:print'],
  },
};

/**
 * OHADA accounting module (EDITION=ohada / ACCOUNTING_ENABLED=true): its permissions and two extra roles.
 * Segregation of duties: the bursar and the accountant prepare, the accountant posts, the principal approves
 * purchases, payroll and the budget, the auditor only reads. Off, none of this exists.
 */
export const ACCOUNTING_PERMISSIONS = {
  'accounting:read': 'View the books: journals, general ledger, trial balance, financial statements',
  'accounting:write': 'Prepare journal entries (drafts) and manage the chart of accounts',
  'accounting:post': 'Post (validate) and reverse journal entries',
  'accounting:close': 'Lock periods and close fiscal years',
  'accounting:settings': 'Change the accounting settings and the account mapping',
  'receivables:write': 'Bill extra fees, grant discounts and scholarships, record receipts, send dunning letters',
  'cash:operate': 'Open and close a cash register session (brouillard de caisse)',
  'treasury:write': 'Manage bank and Mobile Money accounts, reconciliations and internal transfers',
  'purchases:write': 'Manage suppliers, purchase orders, supplier invoices and their payment',
  'purchases:approve': 'Approve or reject purchase orders and supplier invoices',
  'payroll:read': 'View employees, payslips and payroll',
  'payroll:write': 'Manage employees and prepare payroll',
  'payroll:validate': 'Validate and pay the payroll',
  'assets:write': 'Manage the fixed-asset register and depreciation',
  'budget:write': 'Prepare budgets',
  'budget:approve': 'Approve budgets',
  'taxes:write': 'Prepare tax declarations (VAT, withholding, patente) and record their payment',
  'audit:read': 'View the audit trail and export the books for the auditor',
};

const ACCOUNTING_EXTRA = {
  principal: ['accounting:read', 'purchases:approve', 'payroll:read', 'payroll:validate', 'budget:approve', 'audit:read'],
  bursar: ['accounting:read', 'accounting:write', 'receivables:write', 'cash:operate', 'treasury:write', 'purchases:write',
    'assets:write', 'budget:write'],
  cashier: ['cash:operate'],
};

const ACCOUNTING_ROLES = {
  accountant: {
    label: 'Accountant',
    description: 'Keeps the OHADA books: posts and reverses entries, closes periods, payroll, assets, taxes, reconciliations and statements.',
    permissions: ['students:read', 'academics:read', 'registrations:read', 'finance:read', 'items:read', 'sales:read',
      'expenses:read', 'reports:read', ...Object.keys(ACCOUNTING_PERMISSIONS).filter((p) => !['purchases:approve', 'payroll:validate', 'budget:approve'].includes(p))],
  },
  auditor: {
    label: 'Auditor',
    description: 'External auditor or chartered accountant: reads the books, the audit trail and exports them. Changes nothing.',
    permissions: ['students:read', 'academics:read', 'registrations:read', 'finance:read', 'items:read', 'sales:read',
      'expenses:read', 'reports:read', 'accounting:read', 'payroll:read', 'audit:read'],
  },
};

if (isEnabled('accounting')) {
  Object.assign(PERMISSIONS, ACCOUNTING_PERMISSIONS);
  for (const [role, perms] of Object.entries(ACCOUNTING_EXTRA)) ROLES[role].permissions.push(...perms);
  Object.assign(ROLES, ACCOUNTING_ROLES);
}

/** Roles linked to a teacher record: their rights are narrowed to their own courses / class. */
export const TEACHING_ROLES = ['teacher', 'homeroom'];
export const isTeaching = (user) => TEACHING_ROLES.includes(user?.role);

export const permissionsOf = (role) => {
  const perms = ROLES[role]?.permissions ?? [];
  return perms.includes('*') ? Object.keys(PERMISSIONS) : perms;
};

export const can = (user, perm) => !!user && (ROLES[user.role]?.permissions.includes('*') || permissionsOf(user.role).includes(perm));
