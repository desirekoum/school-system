<script setup>
import { ref, computed, watch, onMounted } from 'vue';
import PageHeader from '../../components/PageHeader.vue';
import SlideOver from '../../components/SlideOver.vue';
import StatusBadge from '../../components/StatusBadge.vue';
import AppIcon from '../../components/AppIcon.vue';
import PaginationBar from '../../components/PaginationBar.vue';
import { accountingApi } from '../../api/http';
import { usePaginatedList } from '../../composables/usePaginatedList';
import { num, accLabel, statusLabel, act } from '../../config/accounting';
import { useAuth } from '../../composables/useAuth';
import { t, fmtDate, fmtDateTime } from '../../i18n';

/**
 * Accounting settings (school identity, options, account mapping), fiscal years
 * (period locks, closing checks, deferred income, year-end close) and the audit trail with its hash-chain check.
 */
const { can } = useAuth();
const tabs = computed(() => [can('accounting:read') && 'settings', can('accounting:read') && 'years', can('audit:read') && 'audit'].filter(Boolean));
const tab = ref(tabs.value[0] ?? 'audit');
const error = ref('');
const ok = ref('');

// ---------- Settings ----------
const IDENTITY = ['school.name', 'school.legal_form', 'school.niu', 'school.rccm', 'school.address', 'school.city', 'school.country'];
const OPTIONS = ['accounting.system', 'accounting.currency', 'accounting.four_eyes', 'tax.vat_subject', 'tax.vat_rate', 'tax.withholding_rate', 'tax.due_day', 'rate.EUR', 'rate.USD'];
const BOOLEAN = new Set(['accounting.four_eyes', 'tax.vat_subject']);
const settings = ref(null);
const original = ref({});
const accounts = ref(new Map());
const mapping = computed(() => Object.keys(settings.value ?? {}).filter((k) => /^(account|sale|expense)\./.test(k)).sort());
const changed = computed(() => Object.fromEntries(Object.entries(settings.value ?? {}).filter(([k, v]) => String(v) !== String(original.value[k] ?? ''))));
async function loadSettings() {
  const r = await accountingApi.settings();
  settings.value = { ...r.settings };
  original.value = { ...r.settings };
  if (!accounts.value.size) accounts.value = new Map((await accountingApi.accounts()).accounts.map((a) => [a.code, a]));
}
const saveSettings = () => act(error, () => accountingApi.saveSettings(changed.value), () => { ok.value = t('accounting.settings.saved'); loadSettings(); });

// ---------- Fiscal years ----------
const years = ref([]);
const loadYears = async () => { years.value = await accountingApi.fiscalYears(); };
const togglePeriod = (p) => act(error, () => (p.locked ? accountingApi.unlockPeriod(p.period) : accountingApi.lockPeriod(p.period)), loadYears);
const yearForm = ref(null);
function newYear() {
  const last = years.value.map((y) => y.end_date).sort().pop();
  const start = last ? new Date(Date.parse(`${last}T00:00:00Z`) + 86400000).toISOString().slice(0, 10) : `${new Date().getFullYear()}-01-01`;
  const end = `${Number(start.slice(0, 4)) + (start.slice(5) === '01-01' ? 0 : 1)}-${start.slice(5) === '01-01' ? '12-31' : new Date(Date.parse(`${start}T00:00:00Z`) - 86400000).toISOString().slice(5, 10)}`;
  error.value = '';
  yearForm.value = { code: start.slice(0, 4) === end.slice(0, 4) ? start.slice(0, 4) : `${start.slice(0, 4)}-${end.slice(0, 4)}`, start_date: start, end_date: end };
}
const createYear = () => act(error, () => accountingApi.createFiscalYear(yearForm.value), () => { yearForm.value = null; loadYears(); });

const closing = ref(null);
const deferred = ref(0);
async function openClosing(y) {
  error.value = '';
  closing.value = await accountingApi.closingCheck(y.id);
  deferred.value = closing.value.deferred_income?.suggestion ?? 0;
}
const refreshClosing = () => openClosing(closing.value.fiscal_year);
const postDeferred = () => act(error, () => accountingApi.deferredIncome(closing.value.fiscal_year.id, deferred.value), refreshClosing);
async function closeYear() {
  if (!confirm(t('accounting.settings.confirmClose', { code: closing.value.fiscal_year.code }))) return;
  await act(error, () => accountingApi.closeYear(closing.value.fiscal_year.id), async () => { await loadYears(); await refreshClosing(); });
}

// ---------- Audit trail ----------
const { items: logs, total, totalPages, page, pageSize, search, filters, load: loadAudit } = usePaginatedList(
  (params) => accountingApi.audit(params), { filters: { entity: '', from: '', to: '' } },
);
const chain = ref(null);
const verify = () => act(error, () => accountingApi.verifyChain(), (r) => { chain.value = r; });
const detailText = (d) => (d ? Object.entries(d).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ') : '');

watch(tab, (v) => { error.value = ''; ok.value = ''; if (v === 'settings') loadSettings(); else if (v === 'years') loadYears(); else loadAudit(); });
onMounted(() => { if (tab.value === 'settings') loadSettings(); else if (tab.value === 'years') loadYears(); });
</script>

<template>
  <section>
    <PageHeader :title="t('accounting.settings.title')" :subtitle="t('accounting.settings.subtitle')">
      <button v-if="tab === 'settings' && can('accounting:settings')" class="btn primary" :disabled="!Object.keys(changed).length" @click="saveSettings"><AppIcon name="save" />{{ t('common.save') }}</button>
      <button v-if="tab === 'years' && can('accounting:close')" class="btn primary" @click="newYear"><AppIcon name="plus" />{{ t('accounting.settings.newYear') }}</button>
      <button v-if="tab === 'audit'" class="btn secondary" @click="verify"><AppIcon name="shield" />{{ t('accounting.settings.verify') }}</button>
    </PageHeader>
    <div class="tabs-bar">
      <button v-for="k in tabs" :key="k" :class="{ active: tab === k }" @click="tab = k">{{ t(`accounting.settings.tab.${k}`) }}</button>
    </div>
    <div v-if="error && !closing && !yearForm" class="alert"><AppIcon name="alert" />{{ error }}</div>
    <div v-if="ok" class="alert success"><AppIcon name="check" />{{ ok }}</div>

    <!-- Settings -->
    <template v-if="tab === 'settings' && settings">
      <fieldset :disabled="!can('accounting:settings')" class="settings">
        <div class="card padded">
          <h3>{{ t('accounting.settings.identity') }}</h3>
          <div class="form-grid">
            <label v-for="k in IDENTITY" :key="k" class="field"><span>{{ t(`accounting.settings.key.${k.replace('.', '_')}`) }}</span><input v-model="settings[k]" /></label>
          </div>
        </div>
        <div class="card padded">
          <h3>{{ t('accounting.settings.options') }}</h3>
          <div class="form-grid">
            <template v-for="k in OPTIONS" :key="k">
              <label v-if="BOOLEAN.has(k)" class="check"><input type="checkbox" :checked="settings[k] === 'true'" @change="settings[k] = String($event.target.checked)" />{{ t(`accounting.settings.key.${k.replace('.', '_')}`) }}</label>
              <label v-else-if="k === 'accounting.system'" class="field"><span>{{ t('accounting.settings.key.accounting_system') }}</span>
                <select v-model="settings[k]"><option value="normal">{{ t('accounting.settings.systemNormal') }}</option><option value="smt">{{ t('accounting.settings.systemSmt') }}</option></select></label>
              <label v-else class="field"><span>{{ t(`accounting.settings.key.${k.replace('.', '_')}`) }}</span><input v-model="settings[k]" /></label>
            </template>
          </div>
          <p class="muted small">{{ t('accounting.settings.fourEyesHint') }}</p>
        </div>
        <div class="card padded">
          <h3>{{ t('accounting.settings.mapping') }}</h3>
          <p class="muted small">{{ t('accounting.settings.mappingHint') }}</p>
          <div class="mapping">
            <label v-for="k in mapping" :key="k" class="map-row">
              <span class="mono small">{{ k }}</span>
              <input v-model.trim="settings[k]" class="mono" />
              <span class="muted small">{{ accLabel(accounts.get(settings[k])) || t('accounting.settings.unknownAccount') }}</span>
            </label>
          </div>
        </div>
      </fieldset>
    </template>

    <!-- Fiscal years -->
    <template v-if="tab === 'years'">
      <div v-for="y in years" :key="y.id" class="card padded">
        <div class="year-head">
          <h3>{{ t('accounting.common.fy', { code: y.code }) }} <StatusBadge :value="y.status" :label="statusLabel(y.status)" /></h3>
          <span class="muted small">{{ fmtDate(y.start_date) }} → {{ fmtDate(y.end_date) }} · {{ t('accounting.settings.entriesCount', { n: y.posted, d: y.drafts }) }}<template v-if="y.result != null"> · {{ t('accounting.settings.result', { n: num(y.result) }) }}</template></span>
          <button class="btn secondary sm" @click="openClosing(y)"><AppIcon name="lock" />{{ t('accounting.settings.closing') }}</button>
        </div>
        <div class="periods">
          <button v-for="p in y.periods" :key="p.period" class="period" :class="{ locked: p.locked }" :disabled="y.status === 'closed' || !can('accounting:close')"
                  :title="p.locked ? t('accounting.settings.lockedBy', { n: p.locked_by || '—', d: fmtDateTime(p.locked_at) }) : t('accounting.settings.clickToLock')" @click="togglePeriod(p)">
            <AppIcon :name="p.locked ? 'lock' : 'unlock'" size="14" />{{ p.period.slice(5) }}/{{ p.period.slice(2, 4) }}
          </button>
        </div>
      </div>
      <p class="muted small">{{ t('accounting.settings.lockHint') }}</p>
    </template>

    <!-- Audit trail -->
    <template v-if="tab === 'audit'">
      <div v-if="chain" :class="chain.ok && chain.head_ok ? 'alert success' : 'alert'">
        <AppIcon :name="chain.ok && chain.head_ok ? 'check' : 'alert'" />
        {{ chain.ok && chain.head_ok ? t('accounting.settings.chainOk', { n: chain.entries }) : t('accounting.settings.chainBroken', { list: chain.broken.map((b) => b.number || b.id || b).join(', ') || 'head' }) }}
      </div>
      <div class="card">
        <div class="toolbar">
          <input v-model="search" type="search" :placeholder="t('accounting.settings.searchAudit')" />
          <input v-model="filters.from" type="date" :aria-label="t('accounting.common.from')" />
          <input v-model="filters.to" type="date" :aria-label="t('accounting.common.to')" />
        </div>
        <div class="table-wrap">
          <table class="table compact">
            <thead><tr><th>{{ t('common.date') }}</th><th>{{ t('accounting.settings.user') }}</th><th>{{ t('accounting.settings.action') }}</th><th>{{ t('accounting.settings.object') }}</th><th>{{ t('accounting.settings.details') }}</th></tr></thead>
            <tbody>
              <tr v-for="l in logs" :key="l.id">
                <td class="nowrap">{{ fmtDateTime(l.at) }}</td><td>{{ l.user_name }}</td><td class="mono small">{{ l.action }}</td>
                <td class="small">{{ l.entity }}<template v-if="l.entity_id"> #{{ l.entity_id }}</template></td><td class="muted small details">{{ detailText(l.details) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <PaginationBar v-if="total" v-model:page="page" v-model:page-size="pageSize" :total="total" :total-pages="totalPages" />
      </div>
    </template>

    <!-- Closing -->
    <SlideOver v-if="closing" :title="t('accounting.settings.closingOf', { code: closing.fiscal_year.code })" @close="closing = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <p><StatusBadge :value="closing.fiscal_year.status" :label="statusLabel(closing.fiscal_year.status)" />
        <span class="muted small"> {{ t('accounting.settings.result', { n: num(closing.result) }) }}</span></p>
      <ul class="checks">
        <li v-for="c in closing.checks" :key="c.key" :class="c.ok ? 'ok' : 'ko'">
          <AppIcon :name="c.ok ? 'check' : 'alert'" size="16" />{{ t(`accounting.settings.check.${c.key}`, { n: c.count ?? 0, d: fmtDate(c.end_date), debit: num(c.debit), credit: num(c.credit) }) }}
        </li>
      </ul>
      <template v-if="closing.deferred_income && closing.fiscal_year.status !== 'closed'">
        <h3>{{ t('accounting.settings.deferred') }}</h3>
        <p class="muted small">{{ t('accounting.settings.deferredHint') }}</p>
        <p v-if="closing.deferred_income.posted" class="alert success"><AppIcon name="check" />{{ t('accounting.settings.deferredPosted') }}</p>
        <form v-else-if="can('accounting:close')" class="inline-field" @submit.prevent="postDeferred">
          <input v-model.number="deferred" type="number" min="1" />
          <button class="btn secondary">{{ t('accounting.settings.postDeferred') }}</button>
        </form>
      </template>
      <p class="muted small">{{ t('accounting.settings.closeHint') }}</p>
      <template v-if="closing.fiscal_year.status !== 'closed' && can('accounting:close')" #footer>
        <button class="btn primary" :disabled="!closing.can_close" @click="closeYear"><AppIcon name="lock" />{{ t('accounting.settings.close') }}</button>
      </template>
    </SlideOver>

    <!-- New fiscal year -->
    <SlideOver v-if="yearForm" :title="t('accounting.settings.newYear')" @close="yearForm = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <form id="fy-form" class="form-grid" @submit.prevent="createYear">
        <label class="field wide"><span>{{ t('accounting.common.code') }}</span><input v-model="yearForm.code" required /></label>
        <label class="field"><span>{{ t('accounting.common.from') }}</span><input v-model="yearForm.start_date" type="date" required /></label>
        <label class="field"><span>{{ t('accounting.common.to') }}</span><input v-model="yearForm.end_date" type="date" required /></label>
      </form>
      <template #footer>
        <button class="btn secondary" @click="yearForm = null">{{ t('common.cancel') }}</button>
        <button type="submit" form="fy-form" class="btn primary">{{ t('common.save') }}</button>
      </template>
    </SlideOver>
  </section>
</template>

<style scoped>
.settings { border: 0; padding: 0; margin: 0; display: grid; gap: 1rem; }
.mapping { display: grid; grid-template-columns: repeat(auto-fill, minmax(420px, 1fr)); gap: .4rem 1.5rem; }
.map-row { display: grid; grid-template-columns: 210px 100px 1fr; gap: .5rem; align-items: center; }
.map-row input { padding: .3rem .5rem; }
.year-head { display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; justify-content: space-between; margin-bottom: .75rem; }
.year-head h3 { margin: 0; display: flex; gap: .5rem; align-items: center; }
.periods { display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: .4rem; }
.period { display: inline-flex; align-items: center; justify-content: center; gap: .3rem; padding: .45rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface, #fff); font: inherit; font-size: .85rem; cursor: pointer; }
.period.locked { background: var(--gray-100); color: var(--muted); }
.period:disabled { cursor: default; }
.checks { list-style: none; padding: 0; display: grid; gap: .4rem; }
.checks li { display: flex; gap: .5rem; align-items: center; }
.checks .ok { color: var(--success); }
.checks .ko { color: var(--danger); }
.toolbar { display: flex; flex-wrap: wrap; gap: .5rem; margin-bottom: .75rem; }
.compact td, .compact th { padding: .4rem .6rem; }
.nowrap { white-space: nowrap; }
.details { max-width: 420px; overflow-wrap: anywhere; }
@media (max-width: 640px) { .map-row { grid-template-columns: 1fr 90px; } .map-row > :last-child { grid-column: 1 / -1; } }
</style>
