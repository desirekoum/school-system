import axios from 'axios';

export const http = axios.create({ baseURL: '/api' });

/**
 * Session handling for every call: 401 (session expired) → sign-in page, keeping the page to come back to;
 * 403 PASSWORD_CHANGE_REQUIRED → change-password page. Other errors become one readable message.
 * The router is imported lazily to avoid a circular import (router → views → http).
 */
http.interceptors.response.use(
  (res) => res,
  async (err) => {
    const status = err.response?.status;
    const url = err.config?.url ?? '';
    if (!url.startsWith('/auth/')) {
      const { default: router } = await import('../router');
      const here = router.currentRoute.value;
      if (status === 401 && !here.meta.public) router.replace({ path: '/login', query: { next: here.fullPath } });
      if (err.response?.data?.code === 'PASSWORD_CHANGE_REQUIRED') router.replace('/change-password');
    }
    const e = new Error(err.response?.data?.error ?? err.message);
    e.status = status;
    return Promise.reject(e);
  },
);

/**
 * Factory returning CRUD calls for a REST resource, e.g. resource('students').
 * list() → full array; list({ page, pageSize, search, ...filters }) → { data, total, page, pageSize, totalPages }
 */
export const resource = (name) => ({
  list: (params) => http.get(`/${name}`, { params }).then((r) => r.data),
  get: (id) => http.get(`/${name}/${id}`).then((r) => r.data),
  create: (data) => http.post(`/${name}`, data).then((r) => r.data),
  update: (id, data) => http.put(`/${name}/${id}`, data).then((r) => r.data),
  remove: (id) => http.delete(`/${name}/${id}`),
});

export const studentsApi = {
  ...resource('students'),
  guardians: (id) => http.get(`/students/${id}/guardians`).then((r) => r.data),
  addGuardian: (id, data) => http.post(`/students/${id}/guardians`, data).then((r) => r.data),
  removeGuardian: (id, guardianId) => http.delete(`/students/${id}/guardians/${guardianId}`),
  reportCard: (id, academicYear) => http.get(`/students/${id}/report-card`, { params: { academic_year: academicYear } }).then((r) => r.data),
};
export const guardiansApi = resource('guardians');
export const teachersApi = resource('teachers');
export const coursesApi = resource('courses');
export const classesApi = {
  ...resource('classes'),
  courses: (id) => http.get(`/classes/${id}/courses`).then((r) => r.data),
  assignCourse: (id, data) => http.post(`/classes/${id}/courses`, data).then((r) => r.data),
  unassignCourse: (id, courseId) => http.delete(`/classes/${id}/courses/${courseId}`),
  students: (id, params) => http.get(`/classes/${id}/students`, { params }).then((r) => r.data),
  gradebook: (id, params) => http.get(`/classes/${id}/gradebook`, { params }).then((r) => r.data),
  saveGradebook: (id, data) => http.put(`/classes/${id}/gradebook`, data).then((r) => r.data),
  promotion: (id, academicYear) => http.get(`/classes/${id}/promotion`, { params: { academic_year: academicYear } }).then((r) => r.data),
  promote: (id, data) => http.post(`/classes/${id}/promotion`, data).then((r) => r.data),
  reportCards: (id) => http.get(`/classes/${id}/report-cards`).then((r) => r.data),
  results: (id, trimester) => http.get(`/classes/${id}/results`, { params: { trimester: trimester || undefined } }).then((r) => r.data),
};
export const registrationsApi = {
  list: (params) => http.get('/registrations', { params }).then((r) => r.data),
  create: (data) => http.post('/registrations', data).then((r) => r.data),
  setStatus: (id, status) => http.patch(`/registrations/${id}/status`, { status }).then((r) => r.data),
  remove: (id) => http.delete(`/registrations/${id}`),
};

export const academicYearsApi = {
  ...resource('academic-years'),
  current: () => http.get('/academic-years/current').then((r) => r.data),
  setCurrent: (id) => http.post(`/academic-years/${id}/current`).then((r) => r.data),
  updateTrimester: (id, data) => http.put(`/academic-years/trimesters/${id}`, data).then((r) => r.data),
  updateExam: (id, data) => http.put(`/academic-years/exams/${id}`, data).then((r) => r.data),
};

export const schoolApi = {
  get: () => http.get('/school').then((r) => r.data),
  save: (data) => http.put('/school', data).then((r) => r.data),
};

export const financesApi = {
  accounts: (params) => http.get('/finances/accounts', { params }).then((r) => r.data),
  account: (id) => http.get(`/finances/accounts/${id}`).then((r) => r.data),
  requestPlan: (id, data) => http.put(`/finances/accounts/${id}/plan`, data).then((r) => r.data),
  removePlan: (id) => http.delete(`/finances/accounts/${id}/plan`),
  approvePlan: (planId) => http.post(`/finances/plans/${planId}/approve`).then((r) => r.data),
  rejectPlan: (planId) => http.post(`/finances/plans/${planId}/reject`).then((r) => r.data),
  payments: (params) => http.get('/finances/payments', { params }).then((r) => r.data),
  payment: (id) => http.get(`/finances/payments/${id}`).then((r) => r.data),
  pay: (data) => http.post('/finances/payments', data).then((r) => r.data),
  voidPayment: (id, reason) => http.post(`/finances/payments/${id}/void`, { reason }).then((r) => r.data),
  report: (academicYear) => http.get('/finances/report', { params: { academic_year: academicYear } }).then((r) => r.data),
};

export const itemsApi = resource('items');
const journal = (name) => ({
  list: (params) => http.get(`/${name}`, { params }).then((r) => r.data),
  get: (id) => http.get(`/${name}/${id}`).then((r) => r.data),
  create: (data) => http.post(`/${name}`, data).then((r) => r.data),
  void: (id, reason) => http.post(`/${name}/${id}/void`, { reason }).then((r) => r.data),
});
export const salesApi = journal('sales');
export const expensesApi = journal('expenses');

export const authApi = {
  login: (data) => http.post('/auth/login', data).then((r) => r.data),
  verify: (data) => http.post('/auth/verify', data).then((r) => r.data),
  resend: (challenge) => http.post('/auth/resend', { challenge }).then((r) => r.data),
  me: () => http.get('/auth/me').then((r) => r.data),
  logout: () => http.post('/auth/logout'),
  changePassword: (data) => http.post('/auth/change-password', data).then((r) => r.data),
};

export const usersApi = {
  ...resource('users'),
  roles: () => http.get('/users/roles').then((r) => r.data),
  events: (params) => http.get('/users/events', { params }).then((r) => r.data),
  resetPassword: (id) => http.post(`/users/${id}/reset-password`).then((r) => r.data),
  resetMfa: (id) => http.post(`/users/${id}/reset-mfa`).then((r) => r.data),
  unlock: (id) => http.post(`/users/${id}/unlock`).then((r) => r.data),
  signOut: (id) => http.post(`/users/${id}/sign-out`).then((r) => r.data),
};

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
// Excel imports: the file is sent as the raw request body (no multipart form needed)
export const importApi = {
  template: async (entity) => {
    const { data } = await http.get(`/import/${entity}/template`, { responseType: 'blob' });
    const { saveBlob } = await import('../utils/xlsx');
    saveBlob(data, `schooldoc-${entity}-template.xlsx`);
  },
  run: (entity, file, dryRun) =>
    http.post(`/import/${entity}`, file, { params: { dry_run: dryRun ? 1 : undefined }, headers: { 'Content-Type': XLSX_TYPE } }).then((r) => r.data),
};

export const timetableApi = {
  list: (params) => http.get('/timetable', { params }).then((r) => r.data),   // { class_id } | { teacher_id, academic_year } | { mine: 1 }
  now: (params) => http.get('/timetable/now', { params }).then((r) => r.data),
  create: (data) => http.post('/timetable', data).then((r) => r.data),
  update: (id, data) => http.put(`/timetable/${id}`, data).then((r) => r.data),
  remove: (id) => http.delete(`/timetable/${id}`),
};

export const attendanceApi = {
  day: (params) => http.get('/attendance/day', { params }).then((r) => r.data),
  sheet: (slotId, date) => http.get(`/attendance/slots/${slotId}/${date}`).then((r) => r.data),
  save: (slotId, date, records) => http.put(`/attendance/slots/${slotId}/${date}`, { records }).then((r) => r.data),
  report: (params) => http.get('/attendance/report', { params }).then((r) => r.data),
  register: (params) => http.get('/attendance/register', { params }).then((r) => r.data),
  student: (id, params) => http.get(`/attendance/students/${id}`, { params }).then((r) => r.data),
};

// ---------- OHADA accounting module (only reachable when the backend has it switched on) ----------
const A = '/accounting';
const get = (url, params) => http.get(url, { params }).then((r) => r.data);
const post = (url, data) => http.post(url, data ?? {}).then((r) => r.data);
const put = (url, data) => http.put(url, data).then((r) => r.data);
async function download(url, params, fallbackName) {
  const res = await http.get(url, { params, responseType: 'blob' });
  const name = /filename="([^"]+)"/.exec(res.headers['content-disposition'] ?? '')?.[1] ?? fallbackName;
  const { saveBlob } = await import('../utils/xlsx');
  saveBlob(res.data, name);
}

export const accountingApi = {
  summary: () => get(`${A}/summary`),
  settings: () => get(`${A}/settings`),
  saveSettings: (data) => put(`${A}/settings`, data),
  accounts: () => get(`${A}/accounts`),
  createAccount: (data) => post(`${A}/accounts`, data),
  updateAccount: (code, data) => put(`${A}/accounts/${code}`, data),
  deleteAccount: (code) => http.delete(`${A}/accounts/${code}`),
  journals: () => get(`${A}/journals`),
  fiscalYears: () => get(`${A}/fiscal-years`),
  createFiscalYear: (data) => post(`${A}/fiscal-years`, data),
  lockPeriod: (period) => post(`${A}/fiscal-years/periods/${period}/lock`),
  unlockPeriod: (period) => http.delete(`${A}/fiscal-years/periods/${period}/lock`).then((r) => r.data),
  closingCheck: (id) => get(`${A}/fiscal-years/${id}/closing`),
  deferredIncome: (id, amount) => post(`${A}/fiscal-years/${id}/deferred-income`, { amount }),
  closeYear: (id) => post(`${A}/fiscal-years/${id}/close`),
  entries: (params) => get(`${A}/entries`, params),
  entry: (id) => get(`${A}/entries/${id}`),
  createEntry: (data) => post(`${A}/entries`, data),
  updateEntry: (id, data) => put(`${A}/entries/${id}`, data),
  deleteEntry: (id) => http.delete(`${A}/entries/${id}`),
  postEntry: (id) => post(`${A}/entries/${id}/post`),
  reverseEntry: (id, data) => post(`${A}/entries/${id}/reverse`, data),
  syncStatus: () => get(`${A}/sync`),
  sync: () => post(`${A}/sync`),
  trialBalance: (params) => get(`${A}/trial-balance`, params),
  ledger: (params) => get(`${A}/ledger`, params),
  thirdParties: (params) => get(`${A}/third-parties`, params),
  audit: (params) => get(`${A}/audit`, params),
  verifyChain: () => get(`${A}/audit/verify`),
  exportFec: (params) => download(`${A}/exports/fec`, params, 'FEC.txt'),
  exportDsf: (params) => download(`${A}/exports/dsf`, params, 'DSF.xlsx'),
  // Receivables
  aged: (params) => get(`${A}/receivables/aged`, params),
  studentStatement: (id) => get(`${A}/receivables/students/${id}`),
  feeItems: () => get(`${A}/receivables/fee-items`),
  saveFeeItem: (id, data) => (id ? put(`${A}/receivables/fee-items/${id}`, data) : post(`${A}/receivables/fee-items`, data)),
  deleteFeeItem: (id) => http.delete(`${A}/receivables/fee-items/${id}`),
  invoices: (params) => get(`${A}/receivables/invoices`, params),
  invoice: (id) => get(`${A}/receivables/invoices/${id}`),
  createInvoice: (data) => post(`${A}/receivables/invoices`, data),
  bulkInvoice: (data) => post(`${A}/receivables/invoices/bulk`, data),
  cancelInvoice: (id, reason) => post(`${A}/receivables/invoices/${id}/cancel`, { reason }),
  receipts: (params) => get(`${A}/receivables/receipts`, params),
  createReceipt: (data) => post(`${A}/receivables/receipts`, data),
  discounts: (params) => get(`${A}/receivables/discounts`, params),
  addDiscount: (data) => post(`${A}/receivables/discounts`, data),
  removeDiscount: (id) => http.delete(`${A}/receivables/discounts/${id}`),
  siblings: (params) => get(`${A}/receivables/siblings`, params),
  dunning: (data) => post(`${A}/receivables/dunning`, data),
  // Treasury
  treasuryAccounts: () => get(`${A}/treasury/accounts`),
  createTreasuryAccount: (data) => post(`${A}/treasury/accounts`, data),
  updateTreasuryAccount: (id, data) => put(`${A}/treasury/accounts/${id}`, data),
  transfer: (data) => post(`${A}/treasury/transfers`, data),
  sessions: (params) => get(`${A}/treasury/sessions`, params),
  session: (id) => get(`${A}/treasury/sessions/${id}`),
  openSession: (data) => post(`${A}/treasury/sessions`, data),
  closeSession: (id, data) => post(`${A}/treasury/sessions/${id}/close`, data),
  statements: (params) => get(`${A}/treasury/statements`, params),
  statement: (id) => get(`${A}/treasury/statements/${id}`),
  createStatement: (data) => post(`${A}/treasury/statements`, data),
  autoMatch: (id) => post(`${A}/treasury/statements/${id}/auto-match`),
  matchLine: (id, data) => post(`${A}/treasury/statements/${id}/match`, data),
  bookLine: (id, data) => post(`${A}/treasury/statements/${id}/book`, data),
  // Purchases
  suppliers: () => get(`${A}/suppliers`),
  saveSupplier: (id, data) => (id ? put(`${A}/suppliers/${id}`, data) : post(`${A}/suppliers`, data)),
  orders: (params) => get(`${A}/purchase-orders`, params),
  order: (id) => get(`${A}/purchase-orders/${id}`),
  createOrder: (data) => post(`${A}/purchase-orders`, data),
  decideOrder: (id, action) => post(`${A}/purchase-orders/${id}/${action}`),
  supplierInvoices: (params) => get(`${A}/supplier-invoices`, params),
  supplierInvoice: (id) => get(`${A}/supplier-invoices/${id}`),
  createSupplierInvoice: (data) => post(`${A}/supplier-invoices`, data),
  approveSupplierInvoice: (id) => post(`${A}/supplier-invoices/${id}/approve`),
  rejectSupplierInvoice: (id, reason) => post(`${A}/supplier-invoices/${id}/reject`, { reason }),
  paySupplierInvoice: (id, data) => post(`${A}/supplier-invoices/${id}/payments`, data),
  // Payroll
  payrollCountries: () => get(`${A}/payroll/countries`),
  employees: (params) => get(`${A}/payroll/employees`, params),
  saveEmployee: (id, data) => (id ? put(`${A}/payroll/employees/${id}`, data) : post(`${A}/payroll/employees`, data)),
  importTeachers: () => post(`${A}/payroll/employees/import-teachers`),
  payrollRuns: () => get(`${A}/payroll/runs`),
  payrollRun: (id) => get(`${A}/payroll/runs/${id}`),
  createRun: (data) => post(`${A}/payroll/runs`, data),
  recomputeRun: (id, data) => post(`${A}/payroll/runs/${id}/recompute`, data),
  validateRun: (id) => post(`${A}/payroll/runs/${id}/validate`),
  payRun: (id, data) => post(`${A}/payroll/runs/${id}/pay`, data),
  deleteRun: (id) => http.delete(`${A}/payroll/runs/${id}`),
  payslip: (id) => get(`${A}/payroll/payslips/${id}`),
  // Fixed assets
  assets: (params) => get(`${A}/assets`, params),
  asset: (id) => get(`${A}/assets/${id}`),
  createAsset: (data) => post(`${A}/assets`, data),
  updateAsset: (id, data) => put(`${A}/assets/${id}`, data),
  deleteAsset: (id) => http.delete(`${A}/assets/${id}`),
  assetCandidates: () => get(`${A}/assets/candidates`),
  depreciationPreview: (fyId) => get(`${A}/assets/depreciation/${fyId}`),
  runDepreciation: (fyId) => post(`${A}/assets/depreciation/${fyId}`),
  disposeAsset: (id, data) => post(`${A}/assets/${id}/dispose`, data),
  // Budget
  budgets: () => get(`${A}/budgets`),
  budget: (id) => get(`${A}/budgets/${id}`),
  createBudget: (data) => post(`${A}/budgets`, data),
  saveBudgetLines: (id, lines) => put(`${A}/budgets/${id}/lines`, { lines }),
  budgetFromActuals: (id, data) => post(`${A}/budgets/${id}/from-actuals`, data),
  approveBudget: (id) => post(`${A}/budgets/${id}/approve`),
  deleteBudget: (id) => http.delete(`${A}/budgets/${id}`),
  // Statements and taxes
  balanceSheet: (params) => get(`${A}/statements/balance-sheet`, params),
  incomeStatement: (params) => get(`${A}/statements/income`, params),
  cashFlow: (params) => get(`${A}/statements/cash-flow`, params),
  smt: (params) => get(`${A}/statements/smt`, params),
  notes: (params) => get(`${A}/statements/notes`, params),
  taxCalendar: () => get(`${A}/taxes/calendar`),
  taxPreview: (kind, period) => get(`${A}/taxes/preview`, { kind, period }),
  declarations: (params) => get(`${A}/taxes/declarations`, params),
  declaration: (id) => get(`${A}/taxes/declarations/${id}`),
  declare: (data) => post(`${A}/taxes/declarations`, data),
  payDeclaration: (id, data) => post(`${A}/taxes/declarations/${id}/pay`, data),
};
