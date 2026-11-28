<script setup>
import { ref, computed, onMounted } from 'vue';
import PageHeader from '../../components/PageHeader.vue';
import SlideOver from '../../components/SlideOver.vue';
import StatusBadge from '../../components/StatusBadge.vue';
import AppIcon from '../../components/AppIcon.vue';
import { accountingApi } from '../../api/http';
import { METHODS, today } from '../../config/finance';
import { num, accLabel, statusLabel, useAsync, act } from '../../config/accounting';
import { useAuth } from '../../composables/useAuth';
import { t, fmtDate } from '../../i18n';

/**
 * Fixed assets (immobilisations): register, depreciation plan (linear or declining),
 * the year-end depreciation run (one OD entry) and disposals (cessions).
 */
const { can } = useAuth();
const canWrite = computed(() => can('assets:write'));
const error = ref('');
const status = ref('active');
const list = useAsync([]);
const load = () => list.run(() => accountingApi.assets({ status: status.value || undefined }));
const candidates = useAsync([]);
const years = ref([]);
const fyId = ref('');
onMounted(async () => {
  load();
  if (canWrite.value) candidates.run(() => accountingApi.assetCandidates());
  years.value = await accountingApi.fiscalYears();
  fyId.value = years.value.find((y) => y.status === 'open')?.id ?? years.value[0]?.id ?? '';
});
const totals = computed(() => list.data.value.reduce((s, a) => ({ cost: s.cost + a.cost, dep: s.dep + a.depreciated, net: s.net + a.net_value }), { cost: 0, dep: 0, net: 0 }));

// ---------- Detail and disposal ----------
const asset = ref(null);
const openAsset = async (id) => { error.value = ''; dispose.value = null; asset.value = await accountingApi.asset(id); };
const dispose = ref(null);
// Depreciation already posted for a plan year (its OD entry number in the tooltip)
const bookedIn = (year) => asset.value?.booked.find((b) => b.fiscal_year === String(year));
const startDispose = () => { dispose.value = { date: today(), price: 0, method: 'cash', reference: '' }; };
const confirmDispose = () => act(error, () => accountingApi.disposeAsset(asset.value.id, dispose.value), async () => { await openAsset(asset.value.id); load(); });
async function removeAsset() {
  if (!confirm(t('accounting.assets.confirmDelete', { n: asset.value.label }))) return;
  await act(error, () => accountingApi.deleteAsset(asset.value.id), () => { asset.value = null; load(); });
}

// ---------- New asset (from an expense already booked on a class-2 account, or a fresh acquisition) ----------
const form = ref(null);
function newAsset(c = null) {
  error.value = '';
  form.value = { label: c?.label?.split(' — ').pop() ?? '', account_code: c?.account_code ?? '2442', acquisition_date: c?.entry_date ?? today(), in_service_date: '',
    cost: c?.amount ?? 0, residual_value: 0, useful_life: 3, method: 'linear', prior_depreciation: 0, location: '', supplier: c?.line_label ?? '',
    source_line_id: c?.line_id ?? null, record_acquisition: false, method_paid: 'bank_transfer' };
}
function assetPayload() {
  const { record_acquisition: book, method_paid: method, ...f } = form.value;
  return { ...f, in_service_date: f.in_service_date || undefined, record_acquisition: book && !f.source_line_id ? { method: method || undefined } : undefined };
}
const saveAsset = () => act(error, () => accountingApi.createAsset(assetPayload()), (a) => {
  form.value = null; load(); candidates.run(() => accountingApi.assetCandidates()); openAsset(a.id);
});

// ---------- Year-end depreciation ----------
const run = ref(null);
const preview = () => act(error, () => accountingApi.depreciationPreview(fyId.value), (r) => { run.value = r; });
const post = () => act(error, () => accountingApi.runDepreciation(fyId.value), (r) => { run.value = r; load(); });
</script>

<template>
  <section>
    <PageHeader :title="t('accounting.assets.title')" :subtitle="t('accounting.assets.subtitle')">
      <form class="inline-field" @submit.prevent="preview">
        <select v-model="fyId" :aria-label="t('accounting.common.fiscalYear')"><option v-for="y in years" :key="y.id" :value="y.id">{{ t('accounting.common.fy', { code: y.code }) }}</option></select>
        <button class="btn secondary"><AppIcon name="refresh" />{{ t('accounting.assets.depreciationRun') }}</button>
      </form>
      <button v-if="canWrite" class="btn primary" @click="newAsset()"><AppIcon name="plus" />{{ t('accounting.assets.new') }}</button>
    </PageHeader>
    <div v-if="error && !asset && !form && !run" class="alert"><AppIcon name="alert" />{{ error }}</div>

    <div v-if="candidates.data.value.length" class="card padded notice">
      <h3>{{ t('accounting.assets.candidates', { n: candidates.data.value.length }) }}</h3>
      <p class="muted small">{{ t('accounting.assets.candidatesHint') }}</p>
      <ul class="plain">
        <li v-for="c in candidates.data.value" :key="c.line_id">
          <span class="mono">{{ c.number }}</span> · {{ fmtDate(c.entry_date) }} · {{ c.label }} — <b>{{ num(c.amount) }}</b>
          <button class="btn sm secondary" @click="newAsset(c)">{{ t('accounting.assets.register') }}</button>
        </li>
      </ul>
    </div>

    <div class="card">
      <div class="toolbar">
        <select v-model="status" @change="load"><option value="">{{ t('common.all') }}</option><option value="active">{{ statusLabel('active') }}</option><option value="disposed">{{ statusLabel('disposed') }}</option></select>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>{{ t('accounting.common.code') }}</th><th>{{ t('accounting.assets.label') }}</th><th>{{ t('accounting.common.account') }}</th><th>{{ t('accounting.assets.inService') }}</th>
            <th>{{ t('accounting.assets.method') }}</th><th class="num">{{ t('accounting.assets.cost') }}</th><th class="num">{{ t('accounting.assets.depreciated') }}</th><th class="num">{{ t('accounting.assets.net') }}</th><th>{{ t('common.status') }}</th></tr></thead>
          <tbody>
            <tr v-for="a in list.data.value" :key="a.id" class="clickable" @click="openAsset(a.id)">
              <td class="mono">{{ a.code }}</td><td class="strong">{{ a.label }}</td><td><span class="mono">{{ a.account_code }}</span> <span class="muted small">{{ accLabel({ label: a.account_label, label_en: a.account_label_en }) }}</span></td>
              <td>{{ fmtDate(a.in_service_date) }}</td><td>{{ t(`accounting.assets.methods.${a.method}`) }} · {{ t('accounting.assets.years', { n: a.useful_life }) }}</td>
              <td class="num">{{ num(a.cost) }}</td><td class="num">{{ num(a.depreciated) }}</td><td class="num"><b>{{ num(a.net_value) }}</b></td>
              <td><StatusBadge :value="a.status" :label="statusLabel(a.status)" /></td>
            </tr>
          </tbody>
          <tfoot v-if="list.data.value.length"><tr><td colspan="5">{{ t('common.total') }}</td><td class="num">{{ num(totals.cost) }}</td><td class="num">{{ num(totals.dep) }}</td><td class="num">{{ num(totals.net) }}</td><td /></tr></tfoot>
        </table>
        <div v-if="!list.data.value.length && !list.loading.value" class="empty"><AppIcon name="inbox" size="32" /><p>{{ t('accounting.assets.empty') }}</p></div>
      </div>
    </div>

    <!-- Asset detail: plan, booked depreciation, disposal -->
    <SlideOver v-if="asset" wide :title="`${asset.code} · ${asset.label}`" @close="asset = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <p><StatusBadge :value="asset.status" :label="statusLabel(asset.status)" />
        <span class="muted small"> {{ asset.account_code }} → {{ asset.depreciation_account }} / {{ asset.expense_account }}</span></p>
      <div class="money-grid">
        <div><span class="muted small">{{ t('accounting.assets.cost') }}</span><b>{{ num(asset.cost) }}</b></div>
        <div><span class="muted small">{{ t('accounting.assets.method') }}</span><b>{{ t(`accounting.assets.methods.${asset.method}`) }}, {{ t('accounting.assets.years', { n: asset.useful_life }) }}</b></div>
        <div><span class="muted small">{{ t('accounting.assets.depreciated') }}</span><b>{{ num(asset.depreciated) }}</b></div>
        <div><span class="muted small">{{ t('accounting.assets.net') }}</span><b>{{ num(asset.net_value) }}</b></div>
        <div v-if="asset.prior_depreciation"><span class="muted small">{{ t('accounting.assets.prior') }}</span><b>{{ num(asset.prior_depreciation) }}</b></div>
        <div v-if="asset.status === 'disposed'"><span class="muted small">{{ t('accounting.assets.disposedOn', { d: fmtDate(asset.disposed_at) }) }}</span><b>{{ num(asset.disposal_price) }}</b></div>
      </div>
      <h3>{{ t('accounting.assets.schedule') }}</h3>
      <table class="table compact">
        <thead><tr><th>{{ t('accounting.assets.year') }}</th><th class="num">{{ t('accounting.assets.opening') }}</th><th class="num">{{ t('accounting.assets.annuity') }}</th><th class="num">{{ t('accounting.assets.accumulated') }}</th><th class="num">{{ t('accounting.assets.closing') }}</th><th /></tr></thead>
        <tbody>
          <tr v-for="s in asset.schedule" :key="s.year">
            <td>{{ s.year }}</td><td class="num">{{ num(s.opening) }}</td><td class="num"><b>{{ num(s.amount) }}</b></td><td class="num">{{ num(s.accumulated) }}</td><td class="num">{{ num(s.closing) }}</td>
            <td><span v-if="bookedIn(s.year)" class="booked" :title="bookedIn(s.year).entry_number"><AppIcon name="check" size="16" /></span></td>
          </tr>
        </tbody>
      </table>
      <form v-if="dispose" id="dispose-form" class="form-grid" @submit.prevent="confirmDispose">
        <h3 class="wide">{{ t('accounting.assets.dispose') }}</h3>
        <label class="field"><span>{{ t('common.date') }}</span><input v-model="dispose.date" type="date" required /></label>
        <label class="field"><span>{{ t('accounting.assets.price') }}</span><input v-model.number="dispose.price" type="number" min="0" /></label>
        <label class="field"><span>{{ t('common.method') }}</span><select v-model="dispose.method"><option value="">{{ t('accounting.assets.onCredit') }}</option><option v-for="m in METHODS" :key="m.value" :value="m.value">{{ m.label }}</option></select></label>
        <label class="field"><span>{{ t('common.reference') }}</span><input v-model="dispose.reference" /></label>
        <p class="muted small wide">{{ t('accounting.assets.disposeHint') }}</p>
      </form>
      <template v-if="canWrite && asset.status === 'active'" #footer>
        <button v-if="!asset.booked.length" class="btn secondary" @click="removeAsset">{{ t('common.delete') }}</button>
        <button v-if="!dispose" class="btn primary" @click="startDispose">{{ t('accounting.assets.dispose') }}</button>
        <button v-else type="submit" form="dispose-form" class="btn primary">{{ t('accounting.assets.confirmDispose') }}</button>
      </template>
    </SlideOver>

    <!-- Year-end depreciation -->
    <SlideOver v-if="run" :title="t('accounting.assets.runOf', { code: run.fiscal_year.code })" @close="run = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <p class="muted small">{{ t('accounting.assets.runHint', { d: fmtDate(run.fiscal_year.end_date) }) }}</p>
      <p v-if="run.entry_id" class="alert success"><AppIcon name="check" />{{ t('accounting.assets.posted') }}</p>
      <table class="table compact">
        <thead><tr><th>{{ t('accounting.assets.label') }}</th><th>{{ t('accounting.common.account') }}</th><th class="num">{{ t('accounting.assets.annuity') }}</th></tr></thead>
        <tbody><tr v-for="i in run.items" :key="i.asset_id"><td>{{ i.code }} · {{ i.label }}</td><td class="mono">{{ i.debit }} / {{ i.credit }}</td><td class="num">{{ num(i.amount) }}</td></tr></tbody>
        <tfoot><tr><td colspan="2">{{ t('common.total') }}</td><td class="num">{{ num(run.total) }}</td></tr></tfoot>
      </table>
      <div v-if="!run.items.length" class="empty"><p>{{ t('accounting.assets.nothingToBook') }}</p></div>
      <template v-if="canWrite && run.items.length && !run.entry_id" #footer>
        <button class="btn primary" @click="post"><AppIcon name="check" />{{ t('accounting.assets.postRun', { n: num(run.total) }) }}</button>
      </template>
    </SlideOver>

    <!-- New asset -->
    <SlideOver v-if="form" :title="t('accounting.assets.new')" @close="form = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <form id="asset-form" class="form-grid" @submit.prevent="saveAsset">
        <label class="field wide"><span>{{ t('accounting.assets.label') }}<b class="req">*</b></span><input v-model="form.label" required /></label>
        <label class="field"><span>{{ t('accounting.common.account') }}<b class="req">*</b></span><input v-model="form.account_code" required pattern="2[1-7][0-9]*" class="mono" :disabled="!!form.source_line_id" /></label>
        <label class="field"><span>{{ t('accounting.assets.cost') }}<b class="req">*</b></span><input v-model.number="form.cost" type="number" min="1" required :disabled="!!form.source_line_id" /></label>
        <label class="field"><span>{{ t('accounting.assets.acquired') }}</span><input v-model="form.acquisition_date" type="date" required /></label>
        <label class="field"><span>{{ t('accounting.assets.inService') }}</span><input v-model="form.in_service_date" type="date" /></label>
        <label class="field"><span>{{ t('accounting.assets.method') }}</span><select v-model="form.method"><option value="linear">{{ t('accounting.assets.methods.linear') }}</option><option value="declining">{{ t('accounting.assets.methods.declining') }}</option></select></label>
        <label class="field"><span>{{ t('accounting.assets.life') }}</span><input v-model.number="form.useful_life" type="number" min="1" max="100" required /></label>
        <label class="field"><span>{{ t('accounting.assets.residual') }}</span><input v-model.number="form.residual_value" type="number" min="0" /></label>
        <label class="field"><span>{{ t('accounting.assets.prior') }}</span><input v-model.number="form.prior_depreciation" type="number" min="0" /></label>
        <label class="field"><span>{{ t('accounting.assets.location') }}</span><input v-model="form.location" /></label>
        <label class="field"><span>{{ t('accounting.assets.supplier') }}</span><input v-model="form.supplier" /></label>
        <template v-if="!form.source_line_id">
          <label class="check wide"><input v-model="form.record_acquisition" type="checkbox" />{{ t('accounting.assets.recordAcquisition') }}</label>
          <label v-if="form.record_acquisition" class="field"><span>{{ t('common.method') }}</span><select v-model="form.method_paid"><option v-for="m in METHODS" :key="m.value" :value="m.value">{{ m.label }}</option></select></label>
        </template>
        <p v-else class="muted small wide">{{ t('accounting.assets.fromLine') }}</p>
        <p class="muted small wide">{{ t('accounting.assets.methodHint') }}</p>
      </form>
      <template #footer>
        <button class="btn secondary" @click="form = null">{{ t('common.cancel') }}</button>
        <button type="submit" form="asset-form" class="btn primary">{{ t('common.save') }}</button>
      </template>
    </SlideOver>
  </section>
</template>

<style scoped>
.clickable { cursor: pointer; }
.booked { color: var(--success); display: inline-flex; }
.compact td, .compact th { padding: .45rem .6rem; }
.notice { border-left: 4px solid var(--warning, #d97706); }
.plain { list-style: none; padding: 0; margin: .5rem 0 0; display: grid; gap: .4rem; }
.plain li { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; }
.toolbar { display: flex; gap: .5rem; margin-bottom: .75rem; }
</style>
