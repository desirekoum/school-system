<script setup>
import { ref, computed, watch } from 'vue';
import PageHeader from '../../components/PageHeader.vue';
import SlideOver from '../../components/SlideOver.vue';
import StatusBadge from '../../components/StatusBadge.vue';
import AppIcon from '../../components/AppIcon.vue';
import { accountingApi } from '../../api/http';
import { money, METHODS, today } from '../../config/finance';
import { num, CONTRACTS, prevMonth, statusLabel, useAsync, act } from '../../config/accounting';
import { useAuth } from '../../composables/useAuth';
import { t } from '../../i18n';

/** Payroll: staff file, monthly runs (CNPS / IRPP computed by country rules), validation by the principal, payment */
const { can } = useAuth();
const canWrite = computed(() => can('payroll:write'));
const canValidate = computed(() => can('payroll:validate'));
const tab = ref('runs');
const error = ref('');

const runs = useAsync([]);
const loadRuns = () => runs.run(() => accountingApi.payrollRuns());
const employees = useAsync([]);
const loadEmployees = () => employees.run(() => accountingApi.employees());
watch(tab, (v) => (v === 'runs' ? loadRuns() : loadEmployees()), { immediate: true });

// ---------- Runs ----------
const period = ref(prevMonth());
const createRun = () => act(error, () => accountingApi.createRun({ period: period.value }), (r) => { loadRuns(); openRun(r); });
const run = ref(null);
const hours = ref({});
async function openRun(r) {
  error.value = '';
  run.value = r.payslips ? r : await accountingApi.payrollRun(r.id);
  hours.value = Object.fromEntries(run.value.payslips.filter((p) => p.contract === 'vacataire').map((p) => [p.employee_id, p.hours]));
}
const recompute = () => act(error, () => accountingApi.recomputeRun(run.value.id, { hours: hours.value }), (r) => openRun(r));
const validate = () => act(error, () => accountingApi.validateRun(run.value.id), (r) => { openRun(r); loadRuns(); });
const payMethod = ref('');
const payRef = ref('');
const pay = () => act(error, () => accountingApi.payRun(run.value.id, { method: payMethod.value || undefined, reference: payRef.value || undefined, paid_at: today() }), (r) => { openRun(r); loadRuns(); });
async function removeRun() {
  if (!confirm(t('accounting.payroll.confirmDelete', { p: run.value.period }))) return;
  await act(error, () => accountingApi.deleteRun(run.value.id), () => { run.value = null; loadRuns(); });
}

// ---------- Employees ----------
const empForm = ref(null);
const editEmployee = (e = null) => {
  error.value = '';
  empForm.value = e ? { ...e } : { matricule: '', first_name: '', last_name: '', position: '', contract: 'permanent', base_salary: 0, hourly_rate: 0, housing_allowance: 0,
    transport_allowance: 0, other_allowance: 0, children: 0, is_married: false, social_number: '', niu: '', payment_method: 'bank_transfer', bank_account: '', hire_date: '', is_active: true };
};
const saveEmployee = () => act(error, () => accountingApi.saveEmployee(empForm.value.id, empForm.value), () => { empForm.value = null; loadEmployees(); });
const importTeachers = () => act(error, () => accountingApi.importTeachers(), (r) => { alert(t('accounting.payroll.imported', r)); loadEmployees(); });
</script>

<template>
  <section>
    <PageHeader :title="t('accounting.payroll.title')" :subtitle="t('accounting.payroll.subtitle')">
      <template v-if="tab === 'employees' && canWrite">
        <button class="btn secondary" @click="importTeachers"><AppIcon name="teachers" />{{ t('accounting.payroll.importTeachers') }}</button>
        <button class="btn primary" @click="editEmployee()"><AppIcon name="plus" />{{ t('accounting.payroll.newEmployee') }}</button>
      </template>
      <form v-if="tab === 'runs' && canWrite" class="inline-field" @submit.prevent="createRun">
        <input v-model="period" type="month" required :aria-label="t('accounting.payroll.period')" />
        <button class="btn primary"><AppIcon name="plus" />{{ t('accounting.payroll.newRun') }}</button>
      </form>
    </PageHeader>
    <div class="tabs-bar">
      <button v-for="k in ['runs', 'employees']" :key="k" :class="{ active: tab === k }" @click="tab = k">{{ t(`accounting.payroll.tab.${k}`) }}</button>
    </div>
    <div v-if="error && !empForm && !run" class="alert"><AppIcon name="alert" />{{ error }}</div>

    <div v-if="tab === 'runs'" class="card">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>{{ t('accounting.payroll.period') }}</th><th class="num">{{ t('accounting.payroll.staff') }}</th><th class="num">{{ t('accounting.payroll.gross') }}</th><th class="num">{{ t('accounting.payroll.net') }}</th><th class="num">{{ t('accounting.payroll.cost') }}</th><th>{{ t('common.status') }}</th></tr></thead>
          <tbody>
            <tr v-for="r in runs.data.value" :key="r.id" class="clickable" @click="openRun(r)">
              <td class="strong">{{ r.period }}</td><td class="num">{{ r.employees }}</td><td class="num">{{ num(r.gross) }}</td><td class="num"><b>{{ num(r.net) }}</b></td>
              <td class="num">{{ num(r.employer_cost) }}</td><td><StatusBadge :value="r.status" :label="statusLabel(r.status)" /></td>
            </tr>
          </tbody>
        </table>
        <div v-if="!runs.data.value.length" class="empty"><AppIcon name="inbox" size="32" /><p>{{ t('accounting.payroll.noRun') }}</p></div>
      </div>
    </div>

    <div v-if="tab === 'employees'" class="card">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>{{ t('accounting.common.matricule') }}</th><th>{{ t('common.name') }}</th><th>{{ t('accounting.payroll.contract') }}</th><th class="num">{{ t('accounting.payroll.baseSalary') }}</th><th class="num">{{ t('accounting.payroll.hourlyRate') }}</th><th class="num">{{ t('accounting.payroll.allowances') }}</th><th /></tr></thead>
          <tbody>
            <tr v-for="e in employees.data.value" :key="e.id" :class="{ voided: !e.is_active }">
              <td class="mono">{{ e.matricule }}</td><td>{{ e.last_name }} {{ e.first_name }}<div class="muted small">{{ e.position }}</div></td>
              <td><span class="pill">{{ t(`accounting.contract.${e.contract}`) }}</span></td>
              <td class="num">{{ e.base_salary ? num(e.base_salary) : '' }}</td><td class="num">{{ e.hourly_rate ? num(e.hourly_rate) : '' }}</td>
              <td class="num">{{ num(e.housing_allowance + e.transport_allowance + e.other_allowance) }}</td>
              <td class="right"><button v-if="canWrite" class="icon-btn" :title="t('common.edit')" @click="editEmployee(e)"><AppIcon name="edit" size="16" /></button></td>
            </tr>
          </tbody>
        </table>
        <div v-if="!employees.data.value.length" class="empty"><AppIcon name="inbox" size="32" /><p>{{ t('accounting.payroll.noEmployee') }}</p></div>
      </div>
    </div>

    <!-- Run detail -->
    <SlideOver v-if="run" :title="t('accounting.payroll.runOf', { p: run.period })" @close="run = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <div v-if="!run.rules.verified" class="alert"><AppIcon name="alert" />{{ t('accounting.payroll.unverified', { country: run.rules.name }) }}</div>
      <p><StatusBadge :value="run.status" :label="statusLabel(run.status)" /> <span class="muted small">{{ run.rules.name }} · {{ t('accounting.payroll.nPayslips', { n: run.payslips.length }) }}</span></p>
      <div class="money-grid">
        <div><span class="muted small">{{ t('accounting.payroll.gross') }}</span><b>{{ num(run.totals.gross) }}</b></div>
        <div><span class="muted small">{{ t('accounting.payroll.deductions') }}</span><b>{{ num(run.totals.employee_deductions) }}</b></div>
        <div><span class="muted small">{{ t('accounting.payroll.net') }}</span><b>{{ num(run.totals.net) }}</b></div>
        <div><span class="muted small">{{ t('accounting.payroll.charges') }}</span><b>{{ num(run.totals.employer_charges) }}</b></div>
        <div><span class="muted small">{{ t('accounting.payroll.cost') }}</span><b>{{ num(run.employer_cost) }}</b></div>
      </div>
      <table class="table compact">
        <thead><tr><th>{{ t('common.name') }}</th><th class="num">{{ t('accounting.payroll.hours') }}</th><th class="num">{{ t('accounting.payroll.gross') }}</th><th class="num">{{ t('accounting.payroll.net') }}</th><th /></tr></thead>
        <tbody>
          <tr v-for="p in run.payslips" :key="p.id">
            <td>{{ p.last_name }} {{ p.first_name }}<div class="muted small">{{ t(`accounting.contract.${p.contract}`) }}<template v-if="p.details.hours_source"> · {{ t(`accounting.payroll.source.${p.details.hours_source}`) }}</template></div></td>
            <td class="num"><input v-if="run.status === 'draft' && p.contract === 'vacataire' && canWrite" v-model.number="hours[p.employee_id]" type="number" min="0" step="0.25" class="qty-input" />
              <span v-else>{{ p.hours || '' }}</span></td>
            <td class="num">{{ num(p.gross) }}</td><td class="num"><b>{{ num(p.net) }}</b></td>
            <td class="right"><RouterLink :to="`/accounting/payroll/payslips/${p.id}`" class="icon-btn" :title="t('accounting.payroll.payslip')"><AppIcon name="printer" size="16" /></RouterLink></td>
          </tr>
        </tbody>
      </table>
      <div v-if="run.status === 'validated' && canValidate" class="form-grid">
        <label class="field"><span>{{ t('common.method') }}</span><select v-model="payMethod"><option value="">{{ t('accounting.payroll.eachOwnMethod') }}</option><option v-for="m in METHODS" :key="m.value" :value="m.value">{{ m.label }}</option></select></label>
        <label class="field"><span>{{ t('common.reference') }}</span><input v-model="payRef" /></label>
      </div>
      <template #footer>
        <template v-if="run.status === 'draft'">
          <button v-if="canWrite" class="btn secondary" @click="removeRun">{{ t('common.delete') }}</button>
          <button v-if="canWrite" class="btn secondary" @click="recompute"><AppIcon name="refresh" />{{ t('accounting.payroll.recompute') }}</button>
          <button v-if="canValidate" class="btn primary" @click="validate"><AppIcon name="check" />{{ t('accounting.payroll.validate') }}</button>
        </template>
        <button v-if="run.status === 'validated' && canValidate" class="btn primary" @click="pay">{{ t('accounting.payroll.pay', { n: money(run.totals.net) }) }}</button>
      </template>
    </SlideOver>

    <!-- Employee -->
    <SlideOver v-if="empForm" :title="empForm.id ? `${empForm.last_name} ${empForm.first_name}` : t('accounting.payroll.newEmployee')" @close="empForm = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <form id="emp-form" class="form-grid" @submit.prevent="saveEmployee">
        <label class="field"><span>{{ t('accounting.common.matricule') }}<b class="req">*</b></span><input v-model="empForm.matricule" required /></label>
        <label class="field"><span>{{ t('accounting.payroll.position') }}</span><input v-model="empForm.position" /></label>
        <label class="field"><span>{{ t('accounting.payroll.lastName') }}<b class="req">*</b></span><input v-model="empForm.last_name" required /></label>
        <label class="field"><span>{{ t('accounting.payroll.firstName') }}<b class="req">*</b></span><input v-model="empForm.first_name" required /></label>
        <label class="field"><span>{{ t('accounting.payroll.contract') }}</span><select v-model="empForm.contract"><option v-for="c in CONTRACTS" :key="c" :value="c">{{ t(`accounting.contract.${c}`) }}</option></select></label>
        <label class="field"><span>{{ t('accounting.payroll.hireDate') }}</span><input v-model="empForm.hire_date" type="date" /></label>
        <label v-if="empForm.contract !== 'vacataire'" class="field"><span>{{ t('accounting.payroll.baseSalary') }}</span><input v-model.number="empForm.base_salary" type="number" min="0" /></label>
        <label v-else class="field"><span>{{ t('accounting.payroll.hourlyRate') }}</span><input v-model.number="empForm.hourly_rate" type="number" min="0" /></label>
        <label class="field"><span>{{ t('accounting.payroll.housing') }}</span><input v-model.number="empForm.housing_allowance" type="number" min="0" /></label>
        <label class="field"><span>{{ t('accounting.payroll.transport') }}</span><input v-model.number="empForm.transport_allowance" type="number" min="0" /></label>
        <label class="field"><span>{{ t('accounting.payroll.other') }}</span><input v-model.number="empForm.other_allowance" type="number" min="0" /></label>
        <label class="field"><span>{{ t('accounting.payroll.children') }}</span><input v-model.number="empForm.children" type="number" min="0" /></label>
        <label class="check"><input v-model="empForm.is_married" type="checkbox" />{{ t('accounting.payroll.married') }}</label>
        <label class="field"><span>{{ t('accounting.payroll.socialNumber') }}</span><input v-model="empForm.social_number" /></label>
        <label class="field"><span>NIU</span><input v-model="empForm.niu" /></label>
        <label class="field"><span>{{ t('common.method') }}</span><select v-model="empForm.payment_method"><option v-for="m in METHODS" :key="m.value" :value="m.value">{{ m.label }}</option></select></label>
        <label class="field"><span>{{ t('accounting.payroll.bankAccount') }}</span><input v-model="empForm.bank_account" /></label>
        <label class="check"><input v-model="empForm.is_active" type="checkbox" />{{ t('accounting.common.active') }}</label>
      </form>
      <template #footer>
        <button class="btn secondary" @click="empForm = null">{{ t('common.cancel') }}</button>
        <button type="submit" form="emp-form" class="btn primary">{{ t('common.save') }}</button>
      </template>
    </SlideOver>
  </section>
</template>

<style scoped>
.clickable { cursor: pointer; }
.compact td, .compact th { padding: .45rem .6rem; }
</style>
