<script setup>
import { ref, computed, watch, onMounted } from 'vue';
import PageHeader from '../../components/PageHeader.vue';
import AppIcon from '../../components/AppIcon.vue';
import { accountingApi } from '../../api/http';
import { num, accLabel, lineLabel, useAsync } from '../../config/accounting';
import { useAuth } from '../../composables/useAuth';
import { t, fmtDate } from '../../i18n';

/**
 * SYSCOHADA financial statements (états financiers) of a fiscal year, to a date:
 * Bilan (actif / passif), Compte de résultat, TFT, SMT (système minimal de trésorerie) and the main notes.
 * Each balance maps to exactly one REF line; N-1 comes from the previous fiscal year when it exists.
 */
const { can } = useAuth();
const TABS = ['balance', 'income', 'cashflow', 'smt', 'notes'];
const LOADERS = { balance: 'balanceSheet', income: 'incomeStatement', cashflow: 'cashFlow', smt: 'smt', notes: 'notes' };
const tab = ref('balance');
const years = ref([]);
const fyId = ref('');
const to = ref('');
const hideEmpty = ref(true);
const st = useAsync(null);
const params = () => ({ fiscal_year_id: fyId.value || undefined, to: to.value || undefined });
const load = () => st.run(() => accountingApi[LOADERS[tab.value]](params()));
onMounted(async () => {
  years.value = await accountingApi.fiscalYears();
  fyId.value = years.value.find((y) => y.status === 'open')?.id ?? years.value[0]?.id ?? '';
});
watch([tab, fyId, to], () => { st.data.value = null; if (fyId.value) load(); });

const d = computed(() => st.data.value);
const hasPrev = computed(() => !!d.value?.previous_year);
// Totals always show; detail lines only when they carry a figure (unless the user wants the full model)
const shown = (rows, keys) => (hideEmpty.value ? rows.filter((r) => r.total || keys.some((k) => r[k])) : rows);
const result = computed(() => d.value?.lines?.find((l) => l.ref === 'XI')?.amount);
const smtRows = (o) => Object.entries(o ?? {}).filter(([, v]) => v);

const dsf = () => accountingApi.exportDsf({ fiscal_year_id: fyId.value });
const fec = () => accountingApi.exportFec({ fiscal_year_id: fyId.value });
const print = () => window.print();
</script>

<template>
  <section>
    <PageHeader :title="t('accounting.statements.title')" :subtitle="t('accounting.statements.subtitle')">
      <button class="btn secondary" @click="print"><AppIcon name="printer" />{{ t('common.print') }}</button>
      <template v-if="can('audit:read') || can('accounting:read')">
        <button class="btn secondary" :disabled="!fyId" @click="fec"><AppIcon name="download" />FEC</button>
        <button class="btn primary" :disabled="!fyId" @click="dsf"><AppIcon name="sheet" />{{ t('accounting.statements.dsf') }}</button>
      </template>
    </PageHeader>
    <div class="tabs-bar">
      <button v-for="k in TABS" :key="k" :class="{ active: tab === k }" @click="tab = k">{{ t(`accounting.statements.tab.${k}`) }}</button>
    </div>
    <div class="filters no-print">
      <select v-model="fyId" :aria-label="t('accounting.common.fiscalYear')"><option v-for="y in years" :key="y.id" :value="y.id">{{ t('accounting.common.fy', { code: y.code }) }}</option></select>
      <label class="inline-field small">{{ t('accounting.statements.to') }} <input v-model="to" type="date" /></label>
      <label v-if="['balance', 'income', 'cashflow'].includes(tab)" class="check small"><input v-model="hideEmpty" type="checkbox" />{{ t('accounting.statements.hideEmpty') }}</label>
    </div>
    <div v-if="st.error.value" class="alert"><AppIcon name="alert" />{{ st.error.value }}</div>
    <p v-if="st.loading.value && !d" class="muted">{{ t('common.loading') }}</p>

    <template v-if="d">
      <p class="print-title">
        <b>{{ t(`accounting.statements.tab.${tab}`) }}</b> · {{ t('accounting.common.fy', { code: d.fiscal_year.code }) }} · {{ t('accounting.statements.at', { d: fmtDate(d.to) }) }}
        <span v-if="d.fiscal_year.status !== 'closed'" class="pill">{{ t('accounting.statements.provisional') }}</span>
      </p>

      <!-- Bilan -->
      <template v-if="tab === 'balance'">
        <div v-if="!d.balanced" class="alert"><AppIcon name="alert" />{{ t('accounting.statements.unbalanced', { n: num(d.difference) }) }}</div>
        <div v-if="d.unmapped.length" class="alert"><AppIcon name="alert" />{{ t('accounting.statements.unmapped', { list: d.unmapped.map((u) => u.code || u).join(', ') }) }}</div>
        <div class="two-col">
          <div class="card padded">
            <h3>{{ t('accounting.statements.actif') }}</h3>
            <div class="table-wrap"><table class="table statement">
              <thead><tr><th>REF</th><th>{{ t('accounting.statements.heading') }}</th><th class="num">{{ t('accounting.statements.gross') }}</th><th class="num">{{ t('accounting.statements.depreciation') }}</th><th class="num">{{ t('accounting.statements.net') }}</th><th v-if="hasPrev" class="num">N-1</th></tr></thead>
              <tbody>
                <tr v-for="r in shown(d.actif, ['gross', 'net', 'previous'])" :key="r.ref" :class="{ total: r.total }">
                  <td class="mono">{{ r.ref }}</td><td>{{ lineLabel(r) }}</td><td class="num">{{ num(r.gross) }}</td><td class="num">{{ r.depreciation ? num(r.depreciation) : '' }}</td><td class="num">{{ num(r.net) }}</td><td v-if="hasPrev" class="num">{{ num(r.previous) }}</td>
                </tr>
              </tbody>
            </table></div>
          </div>
          <div class="card padded">
            <h3>{{ t('accounting.statements.passif') }}</h3>
            <div class="table-wrap"><table class="table statement">
              <thead><tr><th>REF</th><th>{{ t('accounting.statements.heading') }}</th><th class="num">{{ t('accounting.statements.net') }}</th><th v-if="hasPrev" class="num">N-1</th></tr></thead>
              <tbody>
                <tr v-for="r in shown(d.passif, ['net', 'previous'])" :key="r.ref" :class="{ total: r.total }">
                  <td class="mono">{{ r.ref }}</td><td>{{ lineLabel(r) }}</td><td class="num">{{ num(r.net) }}</td><td v-if="hasPrev" class="num">{{ num(r.previous) }}</td>
                </tr>
              </tbody>
            </table></div>
          </div>
        </div>
      </template>

      <!-- Compte de résultat / TFT: one signed column -->
      <div v-if="tab === 'income' || tab === 'cashflow'" class="card padded narrow">
        <div v-if="tab === 'income' && result != null" class="kpi-line" :class="result >= 0 ? 'pos' : 'neg'">{{ t(result >= 0 ? 'accounting.statements.profit' : 'accounting.statements.loss') }} : <b>{{ num(result) }}</b></div>
        <div v-if="tab === 'cashflow'" :class="d.ties ? 'alert success' : 'alert'"><AppIcon :name="d.ties ? 'check' : 'alert'" />
          {{ t(d.ties ? 'accounting.statements.ties' : 'accounting.statements.noTie', { n: num(d.closing_in_books) }) }}<template v-if="d.other"> · {{ t('accounting.statements.other', { n: num(d.other) }) }}</template></div>
        <div class="table-wrap"><table class="table statement">
          <thead><tr><th>REF</th><th>{{ t('accounting.statements.heading') }}</th><th class="num">N</th><th v-if="hasPrev" class="num">N-1</th></tr></thead>
          <tbody>
            <tr v-for="r in shown(d.lines, ['amount', 'previous'])" :key="r.ref" :class="{ total: r.total }">
              <td class="mono">{{ r.ref }}</td><td>{{ lineLabel(r) }}</td><td class="num" :class="{ neg: r.amount < 0 }">{{ num(r.amount) }}</td><td v-if="hasPrev" class="num">{{ num(r.previous) }}</td>
            </tr>
          </tbody>
        </table></div>
        <p v-if="tab === 'income'" class="muted small">{{ t('accounting.statements.signHint') }}</p>
      </div>

      <!-- SMT: receipts and payments of the treasury, by counterpart -->
      <div v-if="tab === 'smt'" class="card padded narrow">
        <p class="muted small">{{ t('accounting.statements.smtHint') }}</p>
        <div class="table-wrap"><table class="table statement">
          <tbody>
            <tr class="total"><td>{{ t('accounting.statements.opening', { d: fmtDate(d.from) }) }}</td><td class="num">{{ num(d.opening) }}</td></tr>
            <tr class="section"><td colspan="2">{{ t('accounting.statements.receipts') }}</td></tr>
            <tr v-for="[k, v] in smtRows(d.receipts)" :key="`r${k}`"><td class="indent">{{ t(`accounting.statements.smt.${k}`) }}</td><td class="num">{{ num(v) }}</td></tr>
            <tr class="total"><td>{{ t('accounting.statements.totalReceipts') }}</td><td class="num">{{ num(d.total_receipts) }}</td></tr>
            <tr class="section"><td colspan="2">{{ t('accounting.statements.payments') }}</td></tr>
            <tr v-for="[k, v] in smtRows(d.payments)" :key="`p${k}`"><td class="indent">{{ t(`accounting.statements.smt.${k}`) }}</td><td class="num">{{ num(v) }}</td></tr>
            <tr class="total"><td>{{ t('accounting.statements.totalPayments') }}</td><td class="num">{{ num(d.total_payments) }}</td></tr>
            <tr class="total"><td>{{ t('accounting.statements.closing', { d: fmtDate(d.to) }) }}</td><td class="num">{{ num(d.closing) }}</td></tr>
          </tbody>
        </table></div>
      </div>

      <!-- Notes annexes (main tables) -->
      <div v-if="tab === 'notes'" class="notes">
        <div class="card padded">
          <h3>{{ t('accounting.statements.note.fixedAssets') }}</h3>
          <div class="table-wrap"><table class="table compact">
            <thead><tr><th>{{ t('accounting.common.account') }}</th><th class="num">{{ t('accounting.statements.note.opening') }}</th><th class="num">{{ t('accounting.statements.note.acquisitions') }}</th><th class="num">{{ t('accounting.statements.note.disposals') }}</th><th class="num">{{ t('accounting.statements.note.closing') }}</th></tr></thead>
            <tbody><tr v-for="r in d.fixed_assets" :key="r.group_code"><td class="mono">{{ r.group_code }}</td><td class="num">{{ num(r.gross_opening) }}</td><td class="num">{{ num(r.acquisitions) }}</td><td class="num">{{ num(r.disposals) }}</td><td class="num">{{ num(r.gross_closing) }}</td></tr></tbody>
          </table></div>
        </div>
        <div v-for="k in ['revenue', 'tax_and_social', 'receivables', 'treasury']" :key="k" class="card padded">
          <h3>{{ t(`accounting.statements.note.${k}`) }}</h3>
          <div class="table-wrap"><table class="table compact">
            <tbody><tr v-for="r in d[k]" :key="r.code"><td class="mono">{{ r.code }}</td><td>{{ accLabel(r) }}</td><td class="num">{{ num(r.amount ?? r.balance) }}</td></tr></tbody>
          </table></div>
        </div>
        <div class="card padded">
          <h3>{{ t('accounting.statements.note.staff') }}</h3>
          <p>{{ t('accounting.statements.note.staffLine', { n: d.staff_costs.employees, gross: num(d.staff_costs.gross_pay) }) }}</p>
          <div class="table-wrap"><table class="table compact">
            <tbody><tr v-for="r in d.staff_costs.accounts" :key="r.code"><td class="mono">{{ r.code }}</td><td>{{ accLabel(r) }}</td><td class="num">{{ num(r.amount) }}</td></tr></tbody>
          </table></div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.filters { display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; margin-bottom: 1rem; }
.two-col { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; }
@media (max-width: 1599px) { .two-col { grid-template-columns: 1fr; } }
.narrow { max-width: 900px; }
.statement td, .statement th, .compact td, .compact th { padding: .35rem .55rem; }
.statement tr.total td { font-weight: 700; background: var(--gray-25); border-top: 1px solid var(--border); }
.statement tr.section td { font-weight: 600; color: var(--muted); text-transform: uppercase; font-size: .75rem; padding-top: .9rem; }
.indent { padding-left: 1.5rem !important; }
.neg { color: var(--danger); }
.kpi-line { font-size: 1.05rem; margin-bottom: .75rem; }
.kpi-line.pos b { color: var(--success); }
.kpi-line.neg b { color: var(--danger); }
.notes { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(380px, 100%), 1fr)); gap: 1rem; }
.print-title { margin: 0 0 .75rem; }
@media print { .two-col { grid-template-columns: 1fr 1fr; } .card { break-inside: avoid; } }
</style>
