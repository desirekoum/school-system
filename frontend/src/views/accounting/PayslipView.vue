<script setup>
import { ref, onMounted } from 'vue';
import AppIcon from '../../components/AppIcon.vue';
import { accountingApi } from '../../api/http';
import { money } from '../../config/finance';
import { num, dc } from '../../config/accounting';
import { t, fmtDate } from '../../i18n';
import SchoolBrand from '../../components/SchoolBrand.vue';
import PoweredBy from '../../components/PoweredBy.vue';

/** Bulletin de paie, printable on one A4 page */
const props = defineProps({ id: String });
const p = ref(null);
const error = ref('');
onMounted(async () => {
  try { p.value = await accountingApi.payslip(props.id); } catch (e) { error.value = e.message; }
});
const print = () => window.print();
const monthName = (period) => new Date(`${period}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
</script>

<template>
  <section>
    <div class="page-actions no-print" style="margin-bottom: 1rem">
      <RouterLink to="/accounting/payroll" class="btn secondary">← {{ t('nav.accPayroll') }}</RouterLink>
      <button class="btn primary" @click="print"><AppIcon name="printer" />{{ t('common.print') }}</button>
    </div>
    <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
    <article v-if="p" class="card receipt payslip">
      <header class="receipt-head">
        <SchoolBrand><p class="muted small">{{ p.school.address }} {{ p.school.city }}<br />NIU {{ p.school.niu || '—' }} · RCCM {{ p.school.rccm || '—' }}</p></SchoolBrand>
        <div class="right"><p class="receipt-title">{{ t('accounting.payslip.title') }}</p><p class="muted">{{ monthName(p.period) }}</p></div>
      </header>
      <div class="money-grid">
        <div><span class="muted small">{{ t('accounting.common.matricule') }}</span><b>{{ p.matricule }}</b></div>
        <div><span class="muted small">{{ t('common.name') }}</span><b>{{ p.last_name }} {{ p.first_name }}</b></div>
        <div><span class="muted small">{{ t('accounting.payroll.position') }}</span><b>{{ p.position || '—' }}</b></div>
        <div><span class="muted small">{{ t('accounting.payroll.contract') }}</span><b>{{ t(`accounting.contract.${p.contract}`) }}</b></div>
        <div><span class="muted small">{{ t('accounting.payroll.socialNumber') }}</span><b>{{ p.social_number || '—' }}</b></div>
        <div><span class="muted small">{{ t('accounting.payslip.family') }}</span><b>{{ p.is_married ? t('accounting.payroll.married') : t('accounting.payslip.single') }}, {{ p.children }}</b></div>
      </div>
      <table class="table compact">
        <thead><tr><th>{{ t('accounting.payslip.item') }}</th><th class="num">{{ t('accounting.payslip.base') }}</th><th class="num">{{ t('accounting.payslip.rate') }}</th><th class="num">{{ t('accounting.payslip.gain') }}</th><th class="num">{{ t('accounting.payslip.deduction') }}</th></tr></thead>
        <tbody>
          <tr v-if="p.details.earnings.base"><td>{{ t('accounting.payroll.baseSalary') }}</td><td /><td /><td class="num">{{ num(p.details.earnings.base) }}</td><td /></tr>
          <tr v-if="p.details.earnings.hourly"><td>{{ t('accounting.payslip.hourly') }}</td><td class="num">{{ p.hours }} h</td><td /><td class="num">{{ num(p.details.earnings.hourly) }}</td><td /></tr>
          <tr v-if="p.details.earnings.housing"><td>{{ t('accounting.payroll.housing') }}</td><td /><td /><td class="num">{{ num(p.details.earnings.housing) }}</td><td /></tr>
          <tr v-if="p.details.earnings.transport"><td>{{ t('accounting.payroll.transport') }}</td><td /><td /><td class="num">{{ num(p.details.earnings.transport) }}</td><td /></tr>
          <tr v-if="p.details.earnings.other"><td>{{ t('accounting.payroll.other') }}</td><td /><td /><td class="num">{{ num(p.details.earnings.other) }}</td><td /></tr>
          <tr class="strong"><td>{{ t('accounting.payroll.gross') }}</td><td /><td /><td class="num">{{ num(p.gross) }}</td><td /></tr>
          <tr v-for="d in p.details.employee" :key="d.code"><td>{{ d.label }}</td><td class="num">{{ num(d.base) }}</td><td class="num">{{ d.rate != null ? `${d.rate} %` : '' }}</td><td /><td class="num">{{ dc(d.amount) }}</td></tr>
        </tbody>
        <tfoot><tr><td colspan="3">{{ t('accounting.payslip.totals') }}</td><td class="num">{{ num(p.gross) }}</td><td class="num">{{ num(p.employee_deductions) }}</td></tr></tfoot>
      </table>
      <div class="receipt-amount"><span>{{ t('accounting.payslip.netToPay') }}</span><b>{{ money(p.net) }}</b></div>
      <details class="muted small">
        <summary>{{ t('accounting.payslip.employer') }} : {{ money(p.employer_charges) }}</summary>
        <ul><li v-for="d in p.details.employer" :key="d.code">{{ d.label }} — {{ d.rate }} % × {{ num(d.base) }} = {{ num(d.amount) }}</li></ul>
      </details>
      <div class="receipt-foot">
        <p class="muted small">{{ t('accounting.payslip.paidBy', { method: t(`options.method.${p.payment_method}`), account: p.bank_account || '—' }) }}<br />{{ t('accounting.payslip.keep') }}</p>
        <div><p class="muted small">{{ t('accounting.payslip.employerSignature') }}</p><div class="signature" /></div>
      </div>
      <PoweredBy />
    </article>
  </section>
</template>

<style scoped>
.payslip .compact td, .payslip .compact th { padding: .4rem .6rem; }
.payslip details { margin-top: 1rem; }
</style>
