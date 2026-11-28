<script setup>
import { ref, computed, onMounted } from 'vue';
import PageHeader from '../../components/PageHeader.vue';
import SlideOver from '../../components/SlideOver.vue';
import StatusBadge from '../../components/StatusBadge.vue';
import AppIcon from '../../components/AppIcon.vue';
import { accountingApi } from '../../api/http';
import { num, accLabel, statusLabel, useAsync, act } from '../../config/accounting';
import { useAuth } from '../../composables/useAuth';
import { t, fmtDate } from '../../i18n';

/**
 * Budget vs actual. A line targets an account prefix (66 = all staff costs, 6055 = supplies):
 * actuals are the posted balances of the accounts under it, compared with the share of the year elapsed.
 */
const { can } = useAuth();
const canWrite = computed(() => can('budget:write'));
const canApprove = computed(() => can('budget:approve'));
const error = ref('');
const list = useAsync([]);
const load = () => list.run(() => accountingApi.budgets());
onMounted(load);

const budget = ref(null);
const lines = ref([]);
const editing = computed(() => budget.value?.status === 'draft' && canWrite.value);
async function openBudget(id) {
  error.value = '';
  budget.value = await accountingApi.budget(id);
  lines.value = budget.value.lines.map((l) => ({ account_prefix: l.account_prefix, label: l.label ?? '', amount: l.amount, alert_pct: l.alert_pct }));
}
const addLine = () => lines.value.push({ account_prefix: '', label: '', amount: 0, alert_pct: 90 });
const saveLines = () => act(error, () => accountingApi.saveBudgetLines(budget.value.id, lines.value.filter((l) => l.account_prefix)), () => { openBudget(budget.value.id); load(); });
const approve = () => act(error, () => accountingApi.approveBudget(budget.value.id), () => { openBudget(budget.value.id); load(); });
async function remove() {
  if (!confirm(t('accounting.budget.confirmDelete', { n: budget.value.name }))) return;
  await act(error, () => accountingApi.deleteBudget(budget.value.id), () => { budget.value = null; load(); });
}
const lastYear = (d) => `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`;
const increase = ref(5);
async function fromActuals() {
  if (lines.value.length && !confirm(t('accounting.budget.confirmReplace'))) return;
  const { start_date: from, end_date: to } = budget.value;
  await act(error, () => accountingApi.budgetFromActuals(budget.value.id, { from: lastYear(from), to: lastYear(to), increase_pct: increase.value }), () => { openBudget(budget.value.id); load(); });
}
// Bar width capped at 100 %; the colour says over / warning / ok
const bar = (l) => ({ width: `${Math.min(100, Math.abs(l.pct ?? 0))}%` });

// ---------- New budget ----------
const form = ref(null);
const newBudget = () => { const y = new Date().getFullYear(); error.value = ''; form.value = { name: `Budget ${y}`, start_date: `${y}-01-01`, end_date: `${y}-12-31` }; };
const create = () => act(error, () => accountingApi.createBudget(form.value), (b) => { form.value = null; load(); openBudget(b.id); });
</script>

<template>
  <section>
    <PageHeader :title="t('accounting.budget.title')" :subtitle="t('accounting.budget.subtitle')">
      <button v-if="canWrite" class="btn primary" @click="newBudget"><AppIcon name="plus" />{{ t('accounting.budget.new') }}</button>
    </PageHeader>
    <div v-if="error && !budget && !form" class="alert"><AppIcon name="alert" />{{ error }}</div>
    <div class="card">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>{{ t('common.name') }}</th><th>{{ t('accounting.common.period') }}</th><th class="num">{{ t('accounting.budget.income') }}</th><th class="num">{{ t('accounting.budget.expenses') }}</th><th>{{ t('common.status') }}</th></tr></thead>
          <tbody>
            <tr v-for="b in list.data.value" :key="b.id" class="clickable" @click="openBudget(b.id)">
              <td class="strong">{{ b.name }}</td><td>{{ fmtDate(b.start_date) }} → {{ fmtDate(b.end_date) }}</td>
              <td class="num">{{ num(b.income) }}</td><td class="num">{{ num(b.expenses) }}</td><td><StatusBadge :value="b.status" :label="statusLabel(b.status)" /></td>
            </tr>
          </tbody>
        </table>
        <div v-if="!list.data.value.length && !list.loading.value" class="empty"><AppIcon name="inbox" size="32" /><p>{{ t('accounting.budget.empty') }}</p></div>
      </div>
    </div>

    <SlideOver v-if="budget" :title="budget.name" wide @close="budget = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <p><StatusBadge :value="budget.status" :label="statusLabel(budget.status)" />
        <span class="muted small"> {{ fmtDate(budget.start_date) }} → {{ fmtDate(budget.end_date) }} · {{ t('accounting.budget.elapsed', { n: budget.elapsed_pct }) }}</span></p>
      <div class="money-grid">
        <div><span class="muted small">{{ t('accounting.budget.income') }}</span><b>{{ num(budget.totals.income_actual) }} / {{ num(budget.totals.income) }}</b></div>
        <div><span class="muted small">{{ t('accounting.budget.expenses') }}</span><b>{{ num(budget.totals.expenses_actual) }} / {{ num(budget.totals.expenses) }}</b></div>
        <div><span class="muted small">{{ t('accounting.budget.balance') }}</span><b>{{ num(budget.totals.income_actual - budget.totals.expenses_actual) }}</b></div>
      </div>

      <!-- Draft: editable lines -->
      <template v-if="editing">
        <div class="inline-field" style="margin-bottom: .75rem">
          <button class="btn secondary sm" @click="fromActuals"><AppIcon name="refresh" />{{ t('accounting.budget.fromActuals') }}</button>
          <label class="inline-field small">+<input v-model.number="increase" type="number" step="1" class="qty-input" /> %</label>
        </div>
        <table class="table compact">
          <thead><tr><th>{{ t('accounting.budget.prefix') }}</th><th>{{ t('accounting.common.label') }}</th><th class="num">{{ t('accounting.budget.amount') }}</th><th class="num">{{ t('accounting.budget.alertAt') }}</th><th /></tr></thead>
          <tbody>
            <tr v-for="(l, i) in lines" :key="i">
              <td><input v-model.trim="l.account_prefix" class="mono" pattern="[1-9][0-9]*" size="8" /></td>
              <td><input v-model="l.label" /></td>
              <td class="num"><input v-model.number="l.amount" type="number" min="0" step="1000" /></td>
              <td class="num"><input v-model.number="l.alert_pct" type="number" min="1" max="200" class="qty-input" /></td>
              <td><button class="icon-btn" :title="t('common.delete')" @click="lines.splice(i, 1)"><AppIcon name="trash" size="16" /></button></td>
            </tr>
          </tbody>
        </table>
        <button class="btn secondary sm" @click="addLine"><AppIcon name="plus" />{{ t('accounting.budget.addLine') }}</button>
        <p class="muted small">{{ t('accounting.budget.prefixHint') }}</p>
      </template>

      <!-- Budget vs actual -->
      <div class="table-wrap"><table class="table compact">
        <thead><tr><th>{{ t('accounting.budget.line') }}</th><th class="num">{{ t('accounting.budget.amount') }}</th><th class="num">{{ t('accounting.budget.actual') }}</th><th class="num">{{ t('accounting.budget.remaining') }}</th><th>{{ t('accounting.budget.consumed') }}</th></tr></thead>
        <tbody>
          <tr v-for="l in budget.lines" :key="l.id">
            <td><span class="mono">{{ l.account_prefix }}</span> {{ l.label || accLabel({ label: l.account_label, label_en: l.account_label_en }) }}</td>
            <td class="num">{{ num(l.amount) }}</td><td class="num">{{ num(l.actual) }}</td><td class="num" :class="{ neg: l.remaining < 0 }">{{ num(l.remaining) }}</td>
            <td class="consumed"><div class="meter" :class="l.status"><span :style="bar(l)" /></div><small :title="statusLabel(l.status)">{{ l.pct }} %</small></td>
          </tr>
        </tbody>
      </table></div>
      <template #footer>
        <template v-if="budget.status === 'draft'">
          <button v-if="canWrite" class="btn secondary" @click="remove">{{ t('common.delete') }}</button>
          <button v-if="editing" class="btn secondary" @click="saveLines"><AppIcon name="save" />{{ t('common.save') }}</button>
          <button v-if="canApprove" class="btn primary" @click="approve"><AppIcon name="check" />{{ t('accounting.budget.approve') }}</button>
        </template>
        <span v-else class="muted small">{{ t('accounting.budget.approvedBy', { n: budget.approved_by || '—', d: fmtDate(budget.approved_at) }) }}</span>
      </template>
    </SlideOver>

    <SlideOver v-if="form" :title="t('accounting.budget.new')" @close="form = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <form id="budget-form" class="form-grid" @submit.prevent="create">
        <label class="field wide"><span>{{ t('common.name') }}<b class="req">*</b></span><input v-model="form.name" required /></label>
        <label class="field"><span>{{ t('accounting.common.from') }}</span><input v-model="form.start_date" type="date" required /></label>
        <label class="field"><span>{{ t('accounting.common.to') }}</span><input v-model="form.end_date" type="date" required /></label>
      </form>
      <template #footer>
        <button class="btn secondary" @click="form = null">{{ t('common.cancel') }}</button>
        <button type="submit" form="budget-form" class="btn primary">{{ t('common.save') }}</button>
      </template>
    </SlideOver>
  </section>
</template>

<style scoped>
.clickable { cursor: pointer; }
.compact td, .compact th { padding: .4rem .55rem; }
.compact input { width: 100%; min-width: 0; }
.neg { color: var(--danger); }
.consumed { display: flex; align-items: center; gap: .4rem; min-width: 150px; }
.consumed small { min-width: 3.5em; text-align: right; }
.meter { flex: 1; height: 8px; border-radius: 99px; background: var(--gray-100); overflow: hidden; }
.meter span { display: block; height: 100%; background: var(--success, #16a34a); }
.meter.warning span { background: var(--warning, #d97706); }
.meter.over span { background: var(--danger); }
</style>
