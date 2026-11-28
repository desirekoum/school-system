<script setup>
import { computed, onMounted } from 'vue';
import PageHeader from '../../components/PageHeader.vue';
import AppIcon from '../../components/AppIcon.vue';
import BarChart from '../../components/charts/BarChart.vue';
import { accountingApi } from '../../api/http';
import { money, compact } from '../../config/finance';
import { useAsync, act } from '../../config/accounting';
import { useAuth } from '../../composables/useAuth';
import { t, fmtDate, fmtDateTime } from '../../i18n';

const { can } = useAuth();
const { data: d, loading, error, run } = useAsync();
const sync = useAsync();
const load = () => run(() => accountingApi.summary());
onMounted(() => { load(); sync.run(() => accountingApi.syncStatus()); });

async function runSync() {
  await act(error, () => accountingApi.sync(), (r) => { sync.data.value = r; load(); });
}

const kpis = computed(() => {
  const s = d.value;
  if (!s) return [];
  const debts = s.payables + s.staff + s.social + s.state;
  return [
    { label: t('accounting.dash.treasury'), value: money(s.treasury_total), icon: 'bank', to: '/accounting/treasury' },
    { label: t('accounting.dash.receivables'), value: money(s.receivables), icon: 'wallet', to: '/accounting/receivables' },
    { label: t('accounting.dash.debts'), value: money(debts), sub: t('accounting.dash.debtsSub', { s: compact(s.payables), p: compact(s.staff + s.social), e: compact(s.state) }), icon: 'expense' },
    { label: t('accounting.dash.result', { year: s.fiscal_year.code }), value: money(s.result.net), icon: 'chart', tone: s.result.net >= 0 ? 'success' : 'danger', to: '/accounting/statements' },
  ];
});
const TODO = {
  drafts: ['/accounting/entries', 'warning'], invoices_to_approve: ['/accounting/purchases', 'warning'], orders_to_approve: ['/accounting/purchases', 'warning'],
  invoices_overdue: ['/accounting/purchases', 'danger'], payroll_open: ['/accounting/payroll', 'warning'], open_sessions: ['/accounting/treasury', 'warning'], sync: ['/accounting/settings', 'danger'],
};
const todo = computed(() => Object.entries(d.value?.todo ?? {}).filter(([, n]) => n).map(([k, n]) => ({ k, n, to: TODO[k]?.[0], tone: TODO[k]?.[1] })));
const months = computed(() => (d.value?.monthly ?? []).map((m) => ({ label: m.month, short: m.month.slice(5), value: m.income - m.expenses })));
</script>

<template>
  <section class="dash">
    <PageHeader :title="t('accounting.dash.title')" :subtitle="d ? t('accounting.dash.subtitle', { year: d.fiscal_year.code, date: fmtDate(d.as_of), system: t(`accounting.system.${d.system}`) }) : ''">
      <button v-if="can('accounting:write') || can('accounting:post')" class="btn secondary" @click="runSync"><AppIcon name="refresh" />{{ t('accounting.dash.sync') }}</button>
      <RouterLink to="/accounting/statements" class="btn primary"><AppIcon name="chart" />{{ t('nav.accStatements') }}</RouterLink>
    </PageHeader>
    <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
    <p v-if="sync.data.value" class="muted small no-print">
      {{ sync.data.value.total ? t('accounting.dash.pendingSync', { n: sync.data.value.total }) : t('accounting.dash.inSync') }}
      · {{ t('accounting.dash.lastSync', { at: fmtDateTime(sync.data.value.last_sync_at) }) }}
    </p>

    <template v-if="d">
      <div v-if="todo.length" class="alerts-row">
        <RouterLink v-for="x in todo" :key="x.k" :to="x.to" :class="['alert-chip', x.tone]"><b>{{ x.n }}</b>{{ t(`accounting.todo.${x.k}`) }}</RouterLink>
      </div>
      <div class="kpis">
        <component :is="k.to ? 'RouterLink' : 'div'" v-for="k in kpis" :key="k.label" :to="k.to" class="card kpi">
          <div class="kpi-top"><span class="stat-icon"><AppIcon :name="k.icon" size="20" /></span></div>
          <p class="muted small">{{ k.label }}</p>
          <p class="stat-value" :class="k.tone ? `text-${k.tone}` : ''">{{ k.value }}</p>
          <p v-if="k.sub" class="muted small">{{ k.sub }}</p>
        </component>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header"><h2>{{ t('accounting.dash.accounts') }}</h2><RouterLink to="/accounting/treasury" class="link">{{ t('accounting.common.open') }}</RouterLink></div>
          <ul class="list">
            <li v-for="a in d.treasury" :key="a.id">
              <span><b>{{ a.name }}</b> <span class="muted small mono">{{ a.account_code }}</span>
                <span v-if="a.open_session_id" class="pill">{{ t('accounting.dash.sessionOpen') }}</span></span>
              <b :class="a.balance < 0 ? 'text-danger' : ''">{{ money(a.balance) }}</b>
            </li>
          </ul>
        </div>
        <div class="card">
          <div class="card-header"><h2>{{ t('accounting.dash.monthly') }}</h2><span class="muted small">{{ t('accounting.dash.monthlyHint') }}</span></div>
          <div class="card-body">
            <BarChart v-if="months.length" :items="months" :format="money" :tone="(i) => (i.value < 0 ? 'bar-danger' : '')" />
            <p v-else class="muted">{{ t('accounting.common.nothing') }}</p>
          </div>
        </div>
        <div class="card wide">
          <div class="card-header"><h2>{{ t('accounting.dash.resultDetail') }}</h2></div>
          <div class="money-grid card-body">
            <div><span class="muted small">{{ t('accounting.dash.income') }}</span><b>{{ money(d.result.income) }}</b></div>
            <div><span class="muted small">{{ t('accounting.dash.expenses') }}</span><b>{{ money(d.result.expenses) }}</b></div>
            <div><span class="muted small">{{ t('accounting.dash.hao') }}</span><b>{{ money(d.result.hao) }}</b></div>
          </div>
        </div>
        <div v-if="d.budget_alerts.length" class="card wide">
          <div class="card-header"><h2>{{ t('accounting.dash.budgetAlerts') }}</h2><RouterLink to="/accounting/budgets" class="link">{{ t('accounting.common.open') }}</RouterLink></div>
          <ul class="list">
            <li v-for="b in d.budget_alerts" :key="`${b.budget_id}-${b.account_prefix}`">
              <span><b class="mono">{{ b.account_prefix }}</b> {{ b.label || b.account_label }} <span class="muted small">({{ b.budget }})</span></span>
              <span :class="b.status === 'over' ? 'text-danger' : 'text-warning'">{{ b.pct }} % · {{ money(b.actual) }} / {{ money(b.amount) }}</span>
            </li>
          </ul>
        </div>
      </div>
    </template>
    <div v-else-if="loading" class="empty"><p>{{ t('common.loading') }}</p></div>
  </section>
</template>
