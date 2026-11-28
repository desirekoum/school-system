<script setup>
import { ref, computed, watch } from 'vue';
import PageHeader from '../../components/PageHeader.vue';
import SlideOver from '../../components/SlideOver.vue';
import StatusBadge from '../../components/StatusBadge.vue';
import AppIcon from '../../components/AppIcon.vue';
import { accountingApi } from '../../api/http';
import { money, METHODS, today } from '../../config/finance';
import { num, prevMonth, statusLabel, TAX_KINDS, useAsync, act } from '../../config/accounting';
import { useAuth } from '../../composables/useAuth';
import { t, fmtDate } from '../../i18n';

/**
 * Tax and social declarations. Amounts come from the books at period end:
 * VAT (443 − 445 − credit 4449), withholding (4471), payroll taxes (IRPP/CAC… 4472 + 4478), CNPS (431), and the yearly patente.
 * Due on the 15th of the following month by default (setting tax.due_day).
 */
const { can } = useAuth();
const canWrite = computed(() => can('taxes:write'));
const tab = ref('calendar');
const error = ref('');
const calendar = useAsync([]);
const declarations = useAsync([]);
const reload = () => (tab.value === 'calendar' ? calendar.run(() => accountingApi.taxCalendar()) : declarations.run(() => accountingApi.declarations()));
watch(tab, reload, { immediate: true });

// Calendar grouped by period, newest first: one row per month, one cell per kind
const months = computed(() => {
  const m = new Map();
  for (const c of calendar.data.value) {
    if (!m.has(c.period)) m.set(c.period, { period: c.period, due_date: c.due_date, cells: {} });
    m.get(c.period).cells[c.kind] = c;
  }
  return [...m.values()].sort((a, b) => b.period.localeCompare(a.period));
});
const calendarKinds = computed(() => TAX_KINDS.filter((k) => calendar.data.value.some((c) => c.kind === k)));
const pending = computed(() => calendar.data.value.filter((c) => ['to_declare', 'late', 'overdue'].includes(c.status)));

// ---------- Declare (preview first) ----------
const form = ref(null);
const preview = ref(null);
async function startDeclare(kind = 'payroll', period = prevMonth()) {
  error.value = '';
  form.value = { kind, period: kind === 'patente' ? String(new Date().getFullYear()) : period, amount: 0, reference: '' };
  await loadPreview();
}
async function loadPreview() {
  preview.value = null;
  if (!form.value.period) return;
  await act(error, () => accountingApi.taxPreview(form.value.kind, form.value.period), (p) => { preview.value = p; });
}
watch(() => form.value && [form.value.kind, form.value.period], (v, old) => {
  if (!v || !old) return;
  if (v[0] !== old[0] && (v[0] === 'patente') !== (old[0] === 'patente')) form.value.period = v[0] === 'patente' ? String(new Date().getFullYear()) : prevMonth();
  loadPreview();
});
const declare = () => act(error, () => accountingApi.declare(form.value), (d) => { form.value = null; reload(); open(d); });

// ---------- Declaration detail and payment ----------
const decl = ref(null);
const pay = ref(null);
function open(d) { error.value = ''; decl.value = d; pay.value = d.status === 'declared' && d.amount > 0 ? { method: 'bank_transfer', paid_at: today(), reference: '' } : null; }
async function openCell(c) {
  if (c.declaration_id) open(await accountingApi.declaration(c.declaration_id));
  else if (canWrite.value && c.status !== 'nil') startDeclare(c.kind, c.period);
}
const payIt = () => act(error, () => accountingApi.payDeclaration(decl.value.id, pay.value), (d) => { open(d); reload(); });
const detailLines = (d) => d?.details?.lines ?? [];
</script>

<template>
  <section>
    <PageHeader :title="t('accounting.taxes.title')" :subtitle="t('accounting.taxes.subtitle')">
      <button v-if="canWrite" class="btn primary" @click="startDeclare()"><AppIcon name="plus" />{{ t('accounting.taxes.new') }}</button>
    </PageHeader>
    <div class="tabs-bar">
      <button v-for="k in ['calendar', 'declarations']" :key="k" :class="{ active: tab === k }" @click="tab = k">{{ t(`accounting.taxes.tab.${k}`) }}</button>
    </div>
    <div v-if="error && !form && !decl" class="alert"><AppIcon name="alert" />{{ error }}</div>

    <template v-if="tab === 'calendar'">
      <div v-if="pending.length" class="alert"><AppIcon name="alert" />{{ t('accounting.taxes.pending', { n: pending.length }) }}</div>
      <div class="card">
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>{{ t('accounting.common.period') }}</th><th>{{ t('accounting.taxes.due') }}</th><th v-for="k in calendarKinds" :key="k">{{ t(`accounting.taxes.kind.${k}`) }}</th></tr></thead>
            <tbody>
              <tr v-for="m in months" :key="m.period">
                <td class="strong">{{ m.period }}</td><td>{{ fmtDate(m.due_date) }}</td>
                <td v-for="k in calendarKinds" :key="k">
                  <button v-if="m.cells[k]" class="cell" :class="{ link: m.cells[k].declaration_id || (canWrite && m.cells[k].status !== 'nil') }" @click="openCell(m.cells[k])">
                    <StatusBadge :value="m.cells[k].status" :label="statusLabel(m.cells[k].status)" />
                    <span v-if="m.cells[k].amount" class="small">{{ num(m.cells[k].amount) }}</span>
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="muted small card-body">{{ t('accounting.taxes.calendarHint') }}</p>
      </div>
    </template>

    <div v-else class="card">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>{{ t('accounting.taxes.kindLabel') }}</th><th>{{ t('accounting.common.period') }}</th><th>{{ t('accounting.taxes.due') }}</th><th class="num">{{ t('accounting.taxes.base') }}</th><th class="num">{{ t('accounting.common.amount') }}</th><th>{{ t('accounting.common.entry') }}</th><th>{{ t('common.status') }}</th></tr></thead>
          <tbody>
            <tr v-for="d in declarations.data.value" :key="d.id" class="clickable" @click="open(d)">
              <td class="strong">{{ t(`accounting.taxes.kind.${d.kind}`) }}</td><td>{{ d.period }}</td><td>{{ fmtDate(d.due_date) }}</td>
              <td class="num">{{ num(d.base) }}</td><td class="num"><b>{{ num(d.amount) }}</b></td>
              <td class="mono small">{{ [d.entry_number, d.payment_number].filter(Boolean).join(' · ') }}</td>
              <td><StatusBadge :value="d.status" :label="statusLabel(d.status)" /></td>
            </tr>
          </tbody>
        </table>
        <div v-if="!declarations.data.value.length && !declarations.loading.value" class="empty"><AppIcon name="inbox" size="32" /><p>{{ t('accounting.taxes.empty') }}</p></div>
      </div>
    </div>

    <!-- New declaration -->
    <SlideOver v-if="form" :title="t('accounting.taxes.new')" @close="form = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <form id="tax-form" class="form-grid" @submit.prevent="declare">
        <label class="field"><span>{{ t('accounting.taxes.kindLabel') }}</span><select v-model="form.kind"><option v-for="k in TAX_KINDS" :key="k" :value="k">{{ t(`accounting.taxes.kind.${k}`) }}</option></select></label>
        <label class="field"><span>{{ t('accounting.common.period') }}</span>
          <input v-if="form.kind === 'patente'" v-model="form.period" pattern="\d{4}" required />
          <input v-else v-model="form.period" type="month" required /></label>
        <label v-if="form.kind === 'patente'" class="field"><span>{{ t('accounting.taxes.noticeAmount') }}<b class="req">*</b></span><input v-model.number="form.amount" type="number" min="1" required /></label>
        <label class="field"><span>{{ t('common.reference') }}</span><input v-model="form.reference" /></label>
      </form>
      <template v-if="preview">
        <h3>{{ t('accounting.taxes.preview') }}</h3>
        <div class="money-grid">
          <div><span class="muted small">{{ t('accounting.taxes.due') }}</span><b>{{ fmtDate(preview.due_date) }}</b></div>
          <div v-if="form.kind !== 'patente'"><span class="muted small">{{ t('accounting.taxes.base') }}</span><b>{{ num(preview.base) }}</b></div>
          <div v-if="form.kind !== 'patente'"><span class="muted small">{{ t('accounting.taxes.toPay') }}</span><b>{{ money(preview.amount) }}</b></div>
        </div>
        <template v-if="form.kind === 'vat'">
          <p v-if="!preview.details.vat_subject" class="muted small">{{ t('accounting.taxes.notVatSubject') }}</p>
          <table class="table compact">
            <tbody>
              <tr v-for="r in preview.details.collected" :key="`c${r.account}`"><td>{{ t('accounting.taxes.collected') }}</td><td class="mono">{{ r.account }}</td><td class="num">{{ num(r.amount) }}</td></tr>
              <tr v-for="r in preview.details.deductible" :key="`d${r.account}`"><td>{{ t('accounting.taxes.deductible') }}</td><td class="mono">{{ r.account }}</td><td class="num">−{{ num(r.amount) }}</td></tr>
              <tr v-if="preview.details.credit_brought_forward"><td colspan="2">{{ t('accounting.taxes.creditIn') }}</td><td class="num">−{{ num(preview.details.credit_brought_forward) }}</td></tr>
              <tr v-if="preview.details.credit_carried_forward"><td colspan="2">{{ t('accounting.taxes.creditOut') }}</td><td class="num">{{ num(preview.details.credit_carried_forward) }}</td></tr>
            </tbody>
          </table>
        </template>
        <table v-else-if="detailLines(preview).length" class="table compact">
          <tbody><tr v-for="l in detailLines(preview)" :key="l.account"><td class="mono">{{ l.account }}</td><td class="num">{{ num(l.amount) }}</td></tr></tbody>
        </table>
        <p class="muted small">{{ t(`accounting.taxes.hint.${form.kind}`) }}</p>
      </template>
      <template #footer>
        <button class="btn secondary" @click="form = null">{{ t('common.cancel') }}</button>
        <button type="submit" form="tax-form" class="btn primary" :disabled="form.kind !== 'patente' && form.kind !== 'vat' && !preview?.amount">{{ t('accounting.taxes.declare') }}</button>
      </template>
    </SlideOver>

    <!-- Declaration -->
    <SlideOver v-if="decl" :title="`${t(`accounting.taxes.kind.${decl.kind}`)} · ${decl.period}`" @close="decl = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <p><StatusBadge :value="decl.status" :label="statusLabel(decl.status)" /> <span class="muted small">{{ t('accounting.taxes.dueOn', { d: fmtDate(decl.due_date) }) }} · {{ decl.created_by }}</span></p>
      <div class="money-grid">
        <div><span class="muted small">{{ t('accounting.taxes.base') }}</span><b>{{ num(decl.base) }}</b></div>
        <div><span class="muted small">{{ t('accounting.common.amount') }}</span><b>{{ money(decl.amount) }}</b></div>
        <div v-if="decl.entry_number"><span class="muted small">{{ t('accounting.common.entry') }}</span><b class="mono">{{ decl.entry_number }}</b></div>
        <div v-if="decl.payment_number"><span class="muted small">{{ t('accounting.taxes.payment') }}</span><b class="mono">{{ decl.payment_number }}</b></div>
      </div>
      <table v-if="detailLines(decl).length" class="table compact">
        <tbody><tr v-for="l in detailLines(decl)" :key="l.account"><td class="mono">{{ l.account }}</td><td class="num">{{ num(l.amount) }}</td></tr></tbody>
      </table>
      <form v-if="pay && canWrite" id="pay-form" class="form-grid" @submit.prevent="payIt">
        <h3 class="wide">{{ t('accounting.taxes.pay') }}</h3>
        <label class="field"><span>{{ t('common.method') }}</span><select v-model="pay.method"><option v-for="m in METHODS" :key="m.value" :value="m.value">{{ m.label }}</option></select></label>
        <label class="field"><span>{{ t('common.date') }}</span><input v-model="pay.paid_at" type="date" required /></label>
        <label class="field wide"><span>{{ t('common.reference') }}</span><input v-model="pay.reference" :placeholder="t('accounting.taxes.receiptRef')" /></label>
      </form>
      <template v-if="pay && canWrite" #footer>
        <button type="submit" form="pay-form" class="btn primary">{{ t('accounting.taxes.payAmount', { n: money(decl.amount) }) }}</button>
      </template>
    </SlideOver>
  </section>
</template>

<style scoped>
.clickable { cursor: pointer; }
.compact td, .compact th { padding: .4rem .6rem; }
.cell { display: inline-flex; flex-direction: column; align-items: flex-start; gap: .15rem; border: 0; background: none; padding: 0; font: inherit; color: inherit; cursor: default; }
.cell.link { cursor: pointer; }
</style>
