<script setup>
import { ref, watch, onMounted } from 'vue';
import { useRoute } from 'vue-router';
import PageHeader from '../../components/PageHeader.vue';
import AppIcon from '../../components/AppIcon.vue';
import ExportMenu from '../../components/ExportMenu.vue';
import { accountingApi } from '../../api/http';
import { num, dc, accLabel, useAsync } from '../../config/accounting';
import { exportRows } from '../../utils/xlsx';
import { t, fmtDate } from '../../i18n';

/** Balance générale, grand livre and third-party balances (students 411, suppliers 401, staff 422) */
const route = useRoute();
const tab = ref(route.query.account ? 'ledger' : 'trial');
const years = ref([]);
const q = ref({ fiscal_year_id: '', from: '', to: '', level: '', class: '', account: route.query.account ?? '', kind: 'student' });
const { data, loading, error, run } = useAsync();

onMounted(async () => {
  years.value = await accountingApi.fiscalYears();
  q.value.fiscal_year_id = years.value.find((y) => y.status === 'open')?.id ?? years.value[0]?.id ?? '';
});
const params = () => Object.fromEntries(Object.entries(q.value).filter(([, v]) => v !== ''));
function load() {
  if (tab.value === 'ledger' && !q.value.account) { data.value = null; return; }
  const fn = { trial: accountingApi.trialBalance, ledger: accountingApi.ledger, third: accountingApi.thirdParties }[tab.value];
  run(() => fn(params()));
}
watch([tab, () => q.value.fiscal_year_id, () => q.value.level, () => q.value.class, () => q.value.kind], () => { data.value = null; load(); });

const print = () => window.print();
const openAccount = (code) => { q.value.account = code; tab.value = 'ledger'; };

async function exportIt(format) {
  const d = data.value;
  if (!d) return;
  if (tab.value === 'trial') {
    await exportRows(format, `balance-${d.fiscal_year.code}`, d.rows, [
      ['code', t('accounting.common.account')], ['label', t('accounting.common.label')], ['opening_debit', t('accounting.ledger.openingDebit')], ['opening_credit', t('accounting.ledger.openingCredit')],
      ['debit', t('accounting.ledger.movDebit')], ['credit', t('accounting.ledger.movCredit')], ['closing_debit', t('accounting.ledger.closingDebit')], ['closing_credit', t('accounting.ledger.closingCredit')]]);
  } else if (tab.value === 'ledger') {
    await exportRows(format, `grand-livre-${d.account?.code ?? q.value.account}`, d.lines, [
      ['entry_date', t('common.date')], ['number', t('accounting.common.number')], ['account_code', t('accounting.common.account')], ['label', t('accounting.common.label')],
      ['third_party_name', t('accounting.common.thirdParty')], ['debit', t('accounting.common.debit')], ['credit', t('accounting.common.credit')], ['balance', t('accounting.common.balance')]]);
  } else {
    await exportRows(format, `tiers-${q.value.kind}`, d.rows, [
      ['code', t('accounting.common.code')], ['name', t('common.name')], ['account_code', t('accounting.common.account')],
      ['debit', t('accounting.common.debit')], ['credit', t('accounting.common.credit')], ['balance', t('accounting.common.balance')]]);
  }
}
</script>

<template>
  <section>
    <PageHeader :title="t('accounting.ledger.title')" :subtitle="t('accounting.ledger.subtitle')">
      <ExportMenu @export="exportIt" />
      <button class="btn secondary" @click="print"><AppIcon name="printer" />{{ t('common.print') }}</button>
    </PageHeader>
    <div class="tabs-bar">
      <button :class="{ active: tab === 'trial' }" @click="tab = 'trial'"><AppIcon name="scale" size="16" />{{ t('accounting.ledger.trial') }}</button>
      <button :class="{ active: tab === 'ledger' }" @click="tab = 'ledger'"><AppIcon name="book" size="16" />{{ t('accounting.ledger.general') }}</button>
      <button :class="{ active: tab === 'third' }" @click="tab = 'third'"><AppIcon name="students" size="16" />{{ t('accounting.ledger.third') }}</button>
    </div>
    <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>

    <div class="card">
      <form class="toolbar filters no-print" @submit.prevent="load">
        <select v-if="tab !== 'third'" v-model="q.fiscal_year_id" :aria-label="t('accounting.common.fiscalYear')">
          <option v-for="y in years" :key="y.id" :value="y.id">{{ t('accounting.common.fy', { code: y.code }) }}</option>
        </select>
        <template v-if="tab === 'trial'">
          <select v-model="q.level" :aria-label="t('accounting.ledger.level')">
            <option value="">{{ t('accounting.ledger.detail') }}</option>
            <option v-for="n in [2, 3, 4]" :key="n" :value="n">{{ t('accounting.ledger.digits', { n }) }}</option>
          </select>
          <select v-model="q.class" :aria-label="t('accounting.common.class')">
            <option value="">{{ t('accounting.ledger.allClasses') }}</option>
            <option v-for="c in 9" :key="c" :value="c">{{ t('accounting.common.classN', { n: c }) }}</option>
          </select>
        </template>
        <label v-if="tab === 'ledger'" class="inline-field"><span class="muted small">{{ t('accounting.common.account') }}</span>
          <input v-model="q.account" class="mono" :placeholder="t('accounting.ledger.accountHint')" size="10" /></label>
        <select v-if="tab === 'third'" v-model="q.kind" :aria-label="t('accounting.common.thirdParty')">
          <option v-for="k in ['student', 'supplier', 'employee']" :key="k" :value="k">{{ t(`accounting.kind.${k}`) }}</option>
        </select>
        <label v-if="tab !== 'third'" class="inline-field"><span class="muted small">{{ t('common.from') }}</span><input v-model="q.from" type="date" /></label>
        <label class="inline-field"><span class="muted small">{{ t('common.to') }}</span><input v-model="q.to" type="date" /></label>
        <button class="btn primary sm">{{ t('common.apply') }}</button>
      </form>

      <div class="table-wrap" :class="{ 'is-loading': loading }">
        <!-- Trial balance -->
        <table v-if="tab === 'trial' && data?.rows" class="table ledger">
          <thead>
            <tr><th rowspan="2">{{ t('accounting.common.account') }}</th><th colspan="2" class="center">{{ t('accounting.ledger.opening') }}</th><th colspan="2" class="center">{{ t('accounting.ledger.movements') }}</th><th colspan="2" class="center">{{ t('accounting.ledger.closing') }}</th></tr>
            <tr><th class="num">{{ t('accounting.common.debit') }}</th><th class="num">{{ t('accounting.common.credit') }}</th><th class="num">{{ t('accounting.common.debit') }}</th><th class="num">{{ t('accounting.common.credit') }}</th><th class="num">{{ t('accounting.common.debit') }}</th><th class="num">{{ t('accounting.common.credit') }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in data.rows" :key="r.code">
              <td class="wrap"><a href="#" class="mono strong" @click.prevent="openAccount(r.code)">{{ r.code }}</a> {{ accLabel(r) }}</td>
              <td class="num">{{ dc(r.opening_debit) }}</td><td class="num">{{ dc(r.opening_credit) }}</td>
              <td class="num">{{ dc(r.debit) }}</td><td class="num">{{ dc(r.credit) }}</td>
              <td class="num">{{ dc(r.closing_debit) }}</td><td class="num">{{ dc(r.closing_credit) }}</td>
            </tr>
          </tbody>
          <tfoot><tr>
            <td>{{ t('common.total') }} <span :class="data.balanced ? 'text-success' : 'text-danger'">{{ data.balanced ? t('accounting.ledger.isBalanced') : t('accounting.ledger.notBalanced') }}</span></td>
            <td class="num">{{ num(data.totals.opening_debit) }}</td><td class="num">{{ num(data.totals.opening_credit) }}</td>
            <td class="num">{{ num(data.totals.debit) }}</td><td class="num">{{ num(data.totals.credit) }}</td>
            <td class="num">{{ num(data.totals.closing_debit) }}</td><td class="num">{{ num(data.totals.closing_credit) }}</td>
          </tr></tfoot>
        </table>

        <!-- General ledger -->
        <template v-if="tab === 'ledger'">
          <p v-if="!q.account" class="empty">{{ t('accounting.ledger.chooseAccount') }}</p>
          <template v-else-if="data?.lines">
            <p class="card-body"><b class="mono">{{ data.account?.code ?? q.account }}</b> {{ accLabel(data.account) }}
              · {{ t('accounting.ledger.openingX', { n: num(data.opening) }) }} · {{ t('accounting.ledger.closingX', { n: num(data.closing) }) }}</p>
            <table class="table ledger">
              <thead><tr><th>{{ t('common.date') }}</th><th>{{ t('accounting.common.number') }}</th><th>{{ t('accounting.common.label') }}</th><th class="num">{{ t('accounting.common.debit') }}</th><th class="num">{{ t('accounting.common.credit') }}</th><th class="num">{{ t('accounting.common.balance') }}</th></tr></thead>
              <tbody>
                <tr v-for="l in data.lines" :key="l.id">
                  <td>{{ fmtDate(l.entry_date) }}</td>
                  <td class="mono small">{{ l.number }}<div v-if="l.account_code !== q.account" class="muted">{{ l.account_code }}</div></td>
                  <td class="wrap">{{ l.line_label || l.label }}<div v-if="l.third_party_name" class="muted small">{{ l.third_party_name }}</div></td>
                  <td class="num">{{ dc(l.debit) }}</td><td class="num">{{ dc(l.credit) }}</td><td class="num"><b>{{ num(l.balance) }}</b></td>
                </tr>
              </tbody>
              <tfoot><tr><td colspan="3">{{ t('common.total') }}</td><td class="num">{{ num(data.debit) }}</td><td class="num">{{ num(data.credit) }}</td><td class="num">{{ num(data.closing) }}</td></tr></tfoot>
            </table>
            <p v-if="data.truncated" class="muted small card-body">{{ t('accounting.ledger.truncated') }}</p>
          </template>
        </template>

        <!-- Third parties -->
        <table v-if="tab === 'third' && data?.rows" class="table">
          <thead><tr><th>{{ t('accounting.common.code') }}</th><th>{{ t('common.name') }}</th><th class="num">{{ t('accounting.common.debit') }}</th><th class="num">{{ t('accounting.common.credit') }}</th><th class="num">{{ t('accounting.common.balance') }}</th></tr></thead>
          <tbody>
            <tr v-for="r in data.rows" :key="r.id">
              <td class="mono small">{{ r.code }}</td><td>{{ r.name }}</td>
              <td class="num">{{ dc(r.debit) }}</td><td class="num">{{ dc(r.credit) }}</td><td class="num"><b :class="r.balance < 0 ? 'text-danger' : ''">{{ num(r.balance) }}</b></td>
            </tr>
          </tbody>
          <tfoot><tr><td colspan="2">{{ t('common.total') }}</td><td class="num">{{ num(data.totals.debit) }}</td><td class="num">{{ num(data.totals.credit) }}</td><td class="num">{{ num(data.totals.balance) }}</td></tr></tfoot>
        </table>
        <div v-if="loading && !data" class="empty"><p>{{ t('common.loading') }}</p></div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.ledger td, .ledger th { padding: .45rem .7rem; }
tfoot td { font-weight: 700; border-top: 2px solid var(--border); }
</style>
