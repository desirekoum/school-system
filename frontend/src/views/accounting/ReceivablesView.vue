<script setup>
import { ref, computed, watch, onMounted } from 'vue';
import PageHeader from '../../components/PageHeader.vue';
import SlideOver from '../../components/SlideOver.vue';
import StatusBadge from '../../components/StatusBadge.vue';
import AppIcon from '../../components/AppIcon.vue';
import StudentPicker from '../../components/StudentPicker.vue';
import SchoolBrand from '../../components/SchoolBrand.vue';
import PoweredBy from '../../components/PoweredBy.vue';
import ExportMenu from '../../components/ExportMenu.vue';
import { accountingApi, registrationsApi, classesApi } from '../../api/http';
import { money, METHODS, today } from '../../config/finance';
import { num, FEE_KINDS, DISCOUNT_KINDS, statusLabel, useAsync, act } from '../../config/accounting';
import { exportRows } from '../../utils/xlsx';
import { useAuth } from '../../composables/useAuth';
import { t, fmtDate } from '../../i18n';

/** Student receivables (411): aged balance and dunning, extra-fee invoices, receipts, discounts and scholarships, fee catalog */
const { can } = useAuth();
const canWrite = computed(() => can('receivables:write'));
const tab = ref('aged');
const error = ref('');
const BUCKETS = ['not_due', 'd0_30', 'd31_60', 'd61_90', 'over_90'];

// ---------- Aged balance + dunning ----------
const aged = useAsync();
const onlyOverdue = ref(true);
const selected = ref(new Set());
const loadAged = () => aged.run(() => accountingApi.aged());
const agedRows = computed(() => (aged.data.value?.rows ?? []).filter((r) => !onlyOverdue.value || r.overdue > 0));
const toggleAll = (on) => (selected.value = new Set(on ? agedRows.value.map((r) => r.student_id) : []));
const letters = ref(null);
const level = ref('');
async function dunning() {
  await act(error, () => accountingApi.dunning({ student_ids: [...selected.value], level: level.value || undefined }), (r) => {
    letters.value = r;
    selected.value = new Set();
    loadAged();
  });
}
const printLetters = () => window.print();
const exportAged = (format) => exportRows(format, `balance-agee-${aged.data.value?.as_of}`, agedRows.value, [
  ['matricule', t('accounting.common.matricule')], ['student', t('common.student')], ['class_name', t('common.class')], ['guardian', t('accounting.recv.guardian')],
  ['guardian_phone', t('accounting.recv.phone')], ...BUCKETS.map((b) => [b, t(`accounting.recv.bucket.${b}`)]), ['balance', t('accounting.common.balance')],
  ['days_late', t('accounting.recv.daysLate')], ['dunning_level', t('accounting.recv.level')]]);

// ---------- Invoices (extra fees billed on top of tuition) ----------
const invoices = useAsync([]);
const loadInvoices = () => invoices.run(() => accountingApi.invoices());
const fees = useAsync([]);
const loadFees = () => fees.run(() => accountingApi.feeItems());
const invForm = ref(null);
function newInvoice() {
  error.value = '';
  invForm.value = { mode: 'one', student: null, class_id: '', fee_item_id: '', label: '', issue_date: today(), due_date: today(), lines: [{ fee_item_id: '', unit_price: '', quantity: 1, discount: 0 }] };
}
const classes = ref([]);
const feeById = (id) => fees.data.value.find((f) => f.id === Number(id));
const invTotal = computed(() => (invForm.value?.lines ?? []).reduce((s, l) => s + (Number(l.quantity) || 1) * (Number(l.unit_price) || feeById(l.fee_item_id)?.amount || 0) - (Number(l.discount) || 0), 0));
async function saveInvoice() {
  const f = invForm.value;
  const after = () => { invForm.value = null; loadInvoices(); };
  if (f.mode === 'class') {
    return act(error, () => accountingApi.bulkInvoice({ fee_item_id: f.fee_item_id, class_id: f.class_id, issue_date: f.issue_date, due_date: f.due_date }), after);
  }
  return act(error, () => accountingApi.createInvoice({ student_id: f.student?.id, label: f.label, issue_date: f.issue_date, due_date: f.due_date,
    lines: f.lines.filter((l) => l.fee_item_id).map((l) => ({ ...l, unit_price: l.unit_price === '' ? undefined : l.unit_price })) }), after);
}
async function cancelInvoice(i) {
  const reason = prompt(t('accounting.recv.cancelPrompt', { n: i.number }));
  if (!reason?.trim()) return;
  await act(error, () => accountingApi.cancelInvoice(i.id, reason), loadInvoices);
}

// ---------- Receipts ----------
const receipts = useAsync([]);
const loadReceipts = () => receipts.run(() => accountingApi.receipts());
const recForm = ref(null);
const newReceipt = () => { error.value = ''; recForm.value = { student: null, amount: '', method: 'cash', reference: '', received_at: today(), label: '' }; };
const saveReceipt = () => act(error, () => accountingApi.createReceipt({ ...recForm.value, student_id: recForm.value.student?.id }), () => { recForm.value = null; loadReceipts(); });

// ---------- Discounts and siblings ----------
const discounts = useAsync([]);
const siblings = useAsync([]);
const loadDiscounts = () => { discounts.run(() => accountingApi.discounts()); siblings.run(() => accountingApi.siblings()); };
const discForm = ref(null);
const regResults = ref([]);
const newDiscount = (reg = null, kind = 'scholarship') => {
  error.value = '';
  discForm.value = { search: '', registration: reg, kind, mode: 'percent', percent: kind === 'sibling' ? 10 : '', amount: '', reason: '' };
};
let timer;
watch(() => discForm.value?.search, (s) => {
  clearTimeout(timer);
  if (!s || s.length < 2) { regResults.value = []; return; }
  timer = setTimeout(async () => (regResults.value = (await registrationsApi.list({ search: s, page: 1, pageSize: 8 })).data), 250);
});
const saveDiscount = () => act(error, () => accountingApi.addDiscount({
  registration_id: discForm.value.registration.registration_id ?? discForm.value.registration.id, kind: discForm.value.kind, reason: discForm.value.reason,
  ...(discForm.value.mode === 'percent' ? { percent: discForm.value.percent } : { amount: discForm.value.amount }),
}), () => { discForm.value = null; loadDiscounts(); });
async function removeDiscount(d) {
  if (!confirm(t('accounting.recv.removeDiscount', { who: d.student }))) return;
  await act(error, () => accountingApi.removeDiscount(d.id), loadDiscounts);
}

// ---------- Fee catalog ----------
const feeForm = ref(null);
const editFee = (f = null) => { error.value = ''; feeForm.value = f ? { ...f } : { code: '', label: '', kind: 'exam', amount: '', account_code: '706130', level: '', is_active: true }; };
const saveFee = () => act(error, () => accountingApi.saveFeeItem(feeForm.value.id, feeForm.value), () => { feeForm.value = null; loadFees(); });

const LOADERS = { aged: loadAged, invoices: () => { loadInvoices(); loadFees(); }, receipts: loadReceipts, discounts: loadDiscounts, fees: loadFees };
watch(tab, (v) => LOADERS[v](), { immediate: true });
onMounted(async () => { classes.value = await classesApi.list(); if (!fees.data.value.length) loadFees(); });
</script>

<template>
  <section>
    <PageHeader :title="t('accounting.recv.title')" :subtitle="t('accounting.recv.subtitle')">
      <template v-if="tab === 'aged'"><ExportMenu @export="exportAged" /></template>
      <button v-if="tab === 'invoices' && canWrite" class="btn primary" @click="newInvoice"><AppIcon name="plus" />{{ t('accounting.recv.newInvoice') }}</button>
      <button v-if="tab === 'receipts' && (canWrite || can('cash:operate'))" class="btn primary" @click="newReceipt"><AppIcon name="plus" />{{ t('accounting.recv.newReceipt') }}</button>
      <button v-if="tab === 'discounts' && canWrite" class="btn primary" @click="newDiscount()"><AppIcon name="plus" />{{ t('accounting.recv.newDiscount') }}</button>
      <button v-if="tab === 'fees' && canWrite" class="btn primary" @click="editFee()"><AppIcon name="plus" />{{ t('accounting.recv.newFee') }}</button>
    </PageHeader>
    <div class="tabs-bar">
      <button v-for="k in ['aged', 'invoices', 'receipts', 'discounts', 'fees']" :key="k" :class="{ active: tab === k }" @click="tab = k">{{ t(`accounting.recv.tab.${k}`) }}</button>
    </div>
    <div v-if="error && !invForm && !recForm && !discForm && !feeForm" class="alert"><AppIcon name="alert" />{{ error }}</div>

    <!-- Aged balance -->
    <template v-if="tab === 'aged' && aged.data.value">
      <div class="att-totals">
        <div v-for="b in BUCKETS" :key="b" class="att-total"><b :class="b === 'over_90' && aged.data.value.totals[b] ? 'text-danger' : ''">{{ money(aged.data.value.totals[b]) }}</b><span>{{ t(`accounting.recv.bucket.${b}`) }}</span></div>
        <div class="att-total"><b>{{ money(aged.data.value.totals.balance) }}</b><span>{{ t('accounting.recv.totalDue') }}</span></div>
      </div>
      <div class="card">
        <div class="toolbar filters">
          <label class="check"><input v-model="onlyOverdue" type="checkbox" />{{ t('accounting.recv.onlyOverdue') }}</label>
          <template v-if="canWrite">
            <select v-model="level" :aria-label="t('accounting.recv.level')"><option value="">{{ t('accounting.recv.nextLevel') }}</option><option v-for="n in 3" :key="n" :value="n">{{ t(`accounting.recv.levelN.${n}`) }}</option></select>
            <button class="btn primary sm" :disabled="!selected.size" @click="dunning"><AppIcon name="mail" size="16" />{{ t('accounting.recv.sendDunning', { n: selected.size }) }}</button>
          </template>
          <span class="journal-total">{{ t('accounting.recv.nStudents', { n: agedRows.length }) }}</span>
        </div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr>
              <th v-if="canWrite"><input type="checkbox" :aria-label="t('common.all')" @change="toggleAll($event.target.checked)" /></th>
              <th>{{ t('common.student') }}</th><th v-for="b in BUCKETS" :key="b" class="num">{{ t(`accounting.recv.bucketShort.${b}`) }}</th><th class="num">{{ t('accounting.common.balance') }}</th><th>{{ t('accounting.recv.dunning') }}</th>
            </tr></thead>
            <tbody>
              <tr v-for="r in agedRows" :key="r.student_id">
                <td v-if="canWrite"><input type="checkbox" :checked="selected.has(r.student_id)" @change="$event.target.checked ? selected.add(r.student_id) : selected.delete(r.student_id)" /></td>
                <td class="wrap"><RouterLink :to="`/students/${r.student_id}`" class="strong">{{ r.student }}</RouterLink><div class="muted small">{{ r.matricule }} · {{ r.class_name }} · {{ r.guardian }} {{ r.guardian_phone }}</div></td>
                <td v-for="b in BUCKETS" :key="b" class="num" :class="{ 'text-danger': b === 'over_90' && r[b] }">{{ r[b] ? num(r[b]) : '' }}</td>
                <td class="num"><b>{{ num(r.balance) }}</b><div v-if="r.days_late" class="muted small">{{ t('accounting.recv.daysLateN', { n: r.days_late }) }}</div></td>
                <td>{{ r.dunning_level ? t(`accounting.recv.levelN.${r.dunning_level}`) : '—' }}<div v-if="r.last_dunning_at" class="muted small">{{ fmtDate(r.last_dunning_at) }}</div></td>
              </tr>
            </tbody>
          </table>
          <div v-if="!agedRows.length" class="empty"><AppIcon name="inbox" size="32" /><p>{{ t('accounting.recv.noneOverdue') }}</p></div>
        </div>
      </div>
    </template>

    <!-- Invoices -->
    <div v-if="tab === 'invoices'" class="card">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>{{ t('accounting.common.number') }}</th><th>{{ t('common.student') }}</th><th>{{ t('common.description') }}</th><th>{{ t('accounting.common.dueDate') }}</th><th class="num">{{ t('common.amount') }}</th><th>{{ t('common.status') }}</th><th /></tr></thead>
          <tbody>
            <tr v-for="i in invoices.data.value" :key="i.id" :class="{ voided: i.status === 'cancelled' }">
              <td class="mono">{{ i.number }}<div class="muted small">{{ fmtDate(i.issue_date) }}</div></td>
              <td>{{ i.student }}<div class="muted small">{{ i.matricule }}</div></td>
              <td class="wrap">{{ i.label || i.summary }}</td>
              <td>{{ fmtDate(i.due_date) }}</td>
              <td class="num"><b>{{ money(i.net) }}</b><div v-if="i.discount" class="muted small">− {{ money(i.discount) }}</div></td>
              <td><StatusBadge :value="i.status" :label="statusLabel(i.status)" /></td>
              <td class="right"><button v-if="canWrite && i.status !== 'cancelled'" class="icon-btn danger" :title="t('accounting.recv.cancel')" @click="cancelInvoice(i)"><AppIcon name="ban" size="16" /></button></td>
            </tr>
          </tbody>
        </table>
        <div v-if="!invoices.data.value.length" class="empty"><AppIcon name="inbox" size="32" /><p>{{ t('accounting.recv.noInvoice') }}</p></div>
      </div>
    </div>

    <!-- Receipts -->
    <div v-if="tab === 'receipts'" class="card">
      <p class="muted small card-body">{{ t('accounting.recv.receiptsHelp') }}</p>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>{{ t('accounting.common.number') }}</th><th>{{ t('common.date') }}</th><th>{{ t('common.student') }}</th><th>{{ t('common.method') }}</th><th class="num">{{ t('common.amount') }}</th></tr></thead>
          <tbody>
            <tr v-for="r in receipts.data.value" :key="r.id">
              <td class="mono">{{ r.number }}</td><td>{{ fmtDate(r.received_at) }}</td><td>{{ r.student }}<div class="muted small">{{ r.matricule }}</div></td>
              <td>{{ METHODS.find((m) => m.value === r.method)?.label }}<div v-if="r.reference" class="muted small">{{ r.reference }}</div></td><td class="num"><b>{{ money(r.amount) }}</b></td>
            </tr>
          </tbody>
        </table>
        <div v-if="!receipts.data.value.length" class="empty"><AppIcon name="inbox" size="32" /><p>{{ t('accounting.common.nothing') }}</p></div>
      </div>
    </div>

    <!-- Discounts -->
    <template v-if="tab === 'discounts'">
      <div class="card">
        <div class="card-header"><h2>{{ t('accounting.recv.discounts') }}</h2></div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>{{ t('common.student') }}</th><th>{{ t('accounting.recv.kind') }}</th><th>{{ t('common.reason') }}</th><th class="num">{{ t('common.amount') }}</th><th class="num">{{ t('accounting.recv.netFee') }}</th><th /></tr></thead>
            <tbody>
              <tr v-for="d in discounts.data.value" :key="d.id">
                <td>{{ d.student }}<div class="muted small">{{ d.matricule }} · {{ d.class_name }} · {{ d.academic_year }}</div></td>
                <td><span class="pill">{{ t(`accounting.discount.${d.kind}`) }}</span></td><td class="wrap">{{ d.reason }}</td>
                <td class="num">{{ money(d.amount) }}</td><td class="num">{{ money(d.net_fee) }}</td>
                <td class="right"><button v-if="canWrite" class="icon-btn danger" :title="t('common.remove')" @click="removeDiscount(d)"><AppIcon name="trash" size="16" /></button></td>
              </tr>
            </tbody>
          </table>
          <div v-if="!discounts.data.value.length" class="empty"><p>{{ t('accounting.recv.noDiscount') }}</p></div>
        </div>
      </div>
      <div class="card">
        <div class="card-header"><h2>{{ t('accounting.recv.siblings') }}</h2><span class="muted small">{{ t('accounting.recv.siblingsHelp', { n: siblings.data.value.length }) }}</span></div>
        <ul class="list">
          <li v-for="f in siblings.data.value.slice(0, 60)" :key="f.guardian_id" class="occupancy">
            <div class="occupancy-head"><b>{{ f.guardian }}</b><span class="muted small">{{ f.phone }}</span></div>
            <div v-for="(c, i) in f.children" :key="c.registration_id" class="occupancy-head small">
              <span>{{ c.student }} · {{ c.class_name }} · {{ money(c.tuition_fee) }}</span>
              <span v-if="c.sibling_discount" class="text-success">− {{ money(c.sibling_discount) }}</span>
              <button v-else-if="canWrite && i > 0" class="link" @click="newDiscount(c, 'sibling')">{{ t('accounting.recv.grantSibling') }}</button>
            </div>
          </li>
        </ul>
      </div>
    </template>

    <!-- Fee catalog -->
    <div v-if="tab === 'fees'" class="card">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>{{ t('accounting.common.code') }}</th><th>{{ t('accounting.common.label') }}</th><th>{{ t('accounting.recv.kind') }}</th><th>{{ t('accounting.common.account') }}</th><th class="num">{{ t('common.amount') }}</th><th /></tr></thead>
          <tbody>
            <tr v-for="f in fees.data.value" :key="f.id" :class="{ voided: !f.is_active }">
              <td class="mono">{{ f.code }}</td><td>{{ f.label }}<div v-if="f.level" class="muted small">{{ f.level }}</div></td><td>{{ t(`accounting.fee.${f.kind}`) }}</td>
              <td class="mono">{{ f.account_code }}</td><td class="num">{{ money(f.amount) }}</td>
              <td class="right"><button v-if="canWrite" class="icon-btn" :title="t('common.edit')" @click="editFee(f)"><AppIcon name="edit" size="16" /></button></td>
            </tr>
          </tbody>
        </table>
        <div v-if="!fees.data.value.length" class="empty"><p>{{ t('accounting.recv.noFee') }}</p></div>
      </div>
    </div>

    <!-- Dunning letters, printed one per page -->
    <SlideOver v-if="letters" own-header :title="t('accounting.recv.lettersTitle', { n: letters.letters.length })" @close="letters = null">
      <button class="btn primary no-print" @click="printLetters"><AppIcon name="printer" />{{ t('common.print') }}</button>
      <div class="letters">
        <article v-for="l in letters.letters" :key="l.student_id" class="letter">
          <header><SchoolBrand><p class="muted small">{{ letters.school.address }} {{ letters.school.city }}<span v-if="letters.school.niu"> · NIU {{ letters.school.niu }}</span></p></SchoolBrand></header>
          <p class="right">{{ letters.school.city }}, {{ fmtDate(letters.date) }}</p>
          <p><b>{{ l.guardian }}</b><br />{{ l.guardian_address }}<br />{{ l.guardian_phone }}</p>
          <h3>{{ t(`accounting.recv.letterTitle.${l.level}`) }}</h3>
          <p>{{ t('accounting.recv.letterBody', { student: l.student, matricule: l.matricule, class: l.class_name, overdue: money(l.overdue), balance: money(l.balance), since: fmtDate(l.oldest_due) }) }}</p>
          <p>{{ t(`accounting.recv.letterAsk.${l.level}`) }}</p>
          <p class="signature-line">{{ t('accounting.recv.bursarSignature') }}</p>
          <PoweredBy />
        </article>
      </div>
    </SlideOver>

    <!-- New invoice -->
    <SlideOver v-if="invForm" :title="t('accounting.recv.newInvoice')" @close="invForm = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <div class="segmented"><button :class="{ active: invForm.mode === 'one' }" @click="invForm.mode = 'one'">{{ t('accounting.recv.oneStudent') }}</button><button :class="{ active: invForm.mode === 'class' }" @click="invForm.mode = 'class'">{{ t('accounting.recv.wholeClass') }}</button></div>
      <div class="form-grid">
        <template v-if="invForm.mode === 'one'">
          <label class="field wide"><span>{{ t('common.student') }}<b class="req">*</b></span><StudentPicker v-model="invForm.student" /></label>
          <label class="field wide"><span>{{ t('common.description') }}</span><input v-model="invForm.label" /></label>
        </template>
        <template v-else>
          <label class="field"><span>{{ t('common.class') }}<b class="req">*</b></span><select v-model="invForm.class_id"><option value="">—</option><option v-for="c in classes" :key="c.id" :value="c.id">{{ c.name }} ({{ c.academic_year }})</option></select></label>
          <label class="field"><span>{{ t('accounting.recv.fee') }}<b class="req">*</b></span><select v-model="invForm.fee_item_id"><option value="">—</option><option v-for="f in fees.data.value.filter((x) => x.is_active)" :key="f.id" :value="f.id">{{ f.label }} · {{ money(f.amount) }}</option></select></label>
        </template>
        <label class="field"><span>{{ t('accounting.recv.issueDate') }}</span><input v-model="invForm.issue_date" type="date" /></label>
        <label class="field"><span>{{ t('accounting.common.dueDate') }}</span><input v-model="invForm.due_date" type="date" :min="invForm.issue_date" /></label>
      </div>
      <template v-if="invForm.mode === 'one'">
        <h3 class="sub-title">{{ t('accounting.recv.fees') }}</h3>
        <div v-for="(l, i) in invForm.lines" :key="i" class="inline-form add-line">
          <select v-model="l.fee_item_id"><option value="">{{ t('accounting.recv.chooseFee') }}</option><option v-for="f in fees.data.value.filter((x) => x.is_active)" :key="f.id" :value="f.id">{{ f.label }} · {{ money(f.amount) }}</option></select>
          <input v-model.number="l.quantity" type="number" min="1" class="qty-input" :aria-label="t('common.quantity')" />
          <input v-model.number="l.discount" type="number" min="0" class="amount-input" :placeholder="t('accounting.recv.discount')" />
          <button class="icon-btn danger" :aria-label="t('common.remove')" @click="invForm.lines.splice(i, 1)"><AppIcon name="x" size="16" /></button>
        </div>
        <button class="btn secondary sm" @click="invForm.lines.push({ fee_item_id: '', unit_price: '', quantity: 1, discount: 0 })"><AppIcon name="plus" size="16" />{{ t('accounting.entries.addLine') }}</button>
        <p class="fee-line">{{ t('common.total') }} <b>{{ money(invTotal) }}</b></p>
        <p v-if="!fees.data.value.length" class="muted small">{{ t('accounting.recv.noFee') }}</p>
      </template>
      <template #footer>
        <button class="btn secondary" @click="invForm = null">{{ t('common.cancel') }}</button>
        <button class="btn primary" @click="saveInvoice">{{ t('accounting.recv.bill') }}</button>
      </template>
    </SlideOver>

    <!-- New receipt -->
    <SlideOver v-if="recForm" :title="t('accounting.recv.newReceipt')" @close="recForm = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <p class="muted small">{{ t('accounting.recv.receiptHelp') }}</p>
      <form id="rec-form" class="form-grid" @submit.prevent="saveReceipt">
        <label class="field wide"><span>{{ t('common.student') }}<b class="req">*</b></span><StudentPicker v-model="recForm.student" /></label>
        <label class="field"><span>{{ t('accounting.common.amountFcfa') }}<b class="req">*</b></span><input v-model.number="recForm.amount" type="number" min="1" required /></label>
        <label class="field"><span>{{ t('common.date') }}</span><input v-model="recForm.received_at" type="date" :max="today()" /></label>
        <label class="field"><span>{{ t('common.method') }}</span><select v-model="recForm.method"><option v-for="m in METHODS" :key="m.value" :value="m.value">{{ m.label }}</option></select></label>
        <label class="field"><span>{{ t('common.reference') }}<b v-if="recForm.method !== 'cash'" class="req">*</b></span><input v-model="recForm.reference" :required="recForm.method !== 'cash'" /></label>
        <label class="field wide"><span>{{ t('common.description') }}</span><input v-model="recForm.label" /></label>
      </form>
      <template #footer>
        <button class="btn secondary" @click="recForm = null">{{ t('common.cancel') }}</button>
        <button type="submit" form="rec-form" class="btn primary">{{ t('accounting.recv.collect') }}</button>
      </template>
    </SlideOver>

    <!-- New discount -->
    <SlideOver v-if="discForm" :title="t('accounting.recv.newDiscount')" @close="discForm = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <p class="muted small">{{ t('accounting.recv.discountHelp') }}</p>
      <div class="form-grid">
        <label class="field wide"><span>{{ t('accounting.recv.registration') }}<b class="req">*</b></span>
          <p v-if="discForm.registration" class="fee-line"><span>{{ discForm.registration.student }} · {{ discForm.registration.class_name }} · {{ money(discForm.registration.tuition_fee) }}</span>
            <button class="link" @click="discForm.registration = null">{{ t('common.change') }}</button></p>
          <template v-else>
            <input v-model="discForm.search" type="search" :placeholder="t('accounting.recv.searchRegistration')" />
            <ul v-if="regResults.length" class="list">
              <li v-for="r in regResults" :key="r.id"><button class="link" @click="discForm.registration = r">{{ r.student }} · {{ r.matricule }} · {{ r.class_name }} · {{ r.academic_year }}</button></li>
            </ul>
          </template>
        </label>
        <label class="field"><span>{{ t('accounting.recv.kind') }}</span><select v-model="discForm.kind"><option v-for="k in DISCOUNT_KINDS" :key="k" :value="k">{{ t(`accounting.discount.${k}`) }}</option></select></label>
        <label class="field"><span>{{ t('accounting.recv.howMuch') }}</span><select v-model="discForm.mode"><option value="percent">%</option><option value="amount">FCFA</option></select></label>
        <label v-if="discForm.mode === 'percent'" class="field"><span>%<b class="req">*</b></span><input v-model.number="discForm.percent" type="number" min="1" max="100" /></label>
        <label v-else class="field"><span>{{ t('accounting.common.amountFcfa') }}<b class="req">*</b></span><input v-model.number="discForm.amount" type="number" min="1" /></label>
        <label class="field wide"><span>{{ t('common.reason') }}<b class="req">*</b></span><input v-model="discForm.reason" /></label>
      </div>
      <template #footer>
        <button class="btn secondary" @click="discForm = null">{{ t('common.cancel') }}</button>
        <button class="btn primary" :disabled="!discForm.registration" @click="saveDiscount">{{ t('accounting.recv.grant') }}</button>
      </template>
    </SlideOver>

    <!-- Fee item -->
    <SlideOver v-if="feeForm" :title="feeForm.id ? feeForm.label : t('accounting.recv.newFee')" @close="feeForm = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <form id="fee-form" class="form-grid" @submit.prevent="saveFee">
        <label class="field"><span>{{ t('accounting.common.code') }}<b class="req">*</b></span><input v-model="feeForm.code" required placeholder="EXAM-BEPC" /></label>
        <label class="field"><span>{{ t('accounting.recv.kind') }}</span><select v-model="feeForm.kind"><option v-for="k in FEE_KINDS" :key="k" :value="k">{{ t(`accounting.fee.${k}`) }}</option></select></label>
        <label class="field wide"><span>{{ t('accounting.common.label') }}<b class="req">*</b></span><input v-model="feeForm.label" required /></label>
        <label class="field"><span>{{ t('accounting.common.amountFcfa') }}</span><input v-model.number="feeForm.amount" type="number" min="0" /></label>
        <label class="field"><span>{{ t('accounting.recv.revenueAccount') }}</span><input v-model="feeForm.account_code" class="mono" required /></label>
        <label class="field"><span>{{ t('accounting.recv.level') }}</span><input v-model="feeForm.level" :placeholder="t('accounting.recv.levelHint')" /></label>
        <label class="check"><input v-model="feeForm.is_active" type="checkbox" />{{ t('accounting.common.active') }}</label>
      </form>
      <template #footer>
        <button class="btn secondary" @click="feeForm = null">{{ t('common.cancel') }}</button>
        <button type="submit" form="fee-form" class="btn primary">{{ t('common.save') }}</button>
      </template>
    </SlideOver>
  </section>
</template>

<style scoped>
.letter { padding: 1.5rem 0; border-bottom: 1px dashed var(--border); line-height: 1.55; }
.letter h3 { margin: 1rem 0 .5rem; }
.signature-line { margin-top: 2rem; text-align: right; }
@media print {
  .letter { break-after: page; border: 0; }
}
</style>
