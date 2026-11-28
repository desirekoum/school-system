<script setup>
import { ref, computed, onMounted } from 'vue';
import PageHeader from '../../components/PageHeader.vue';
import SlideOver from '../../components/SlideOver.vue';
import StatusBadge from '../../components/StatusBadge.vue';
import AppIcon from '../../components/AppIcon.vue';
import PaginationBar from '../../components/PaginationBar.vue';
import ExportMenu from '../../components/ExportMenu.vue';
import { accountingApi } from '../../api/http';
import { usePaginatedList } from '../../composables/usePaginatedList';
import { today } from '../../config/finance';
import { num, dc, accLabel, statusLabel, act } from '../../config/accounting';
import { exportRows } from '../../utils/xlsx';
import { useAuth } from '../../composables/useAuth';
import { t, fmtDate, fmtDateTime } from '../../i18n';

/** Journal (brouillard + journal): every entry, its lines, and manual entries (opérations diverses) */
const { can } = useAuth();
const journals = ref([]);
const accounts = ref([]);
const { items: rows, total, totalPages, page, pageSize, search, filters, loading, error, load } = usePaginatedList(
  (params) => accountingApi.entries(params),
  { filters: { journal_code: '', status: '', from: '', to: '' } },
);
onMounted(async () => {
  journals.value = await accountingApi.journals();
  accounts.value = (await accountingApi.accounts()).accounts.filter((a) => a.is_active);
});
const byCode = computed(() => new Map(accounts.value.map((a) => [a.code, a])));
const journalLabel = (code) => accLabel(journals.value.find((j) => j.code === code)) || code;

// ---------- Detail ----------
const entry = ref(null);
const detailError = ref('');
const openEntry = async (id) => { detailError.value = ''; entry.value = await accountingApi.entry(id); };
const canReverse = computed(() => entry.value?.status === 'posted' && !entry.value.reversed_by && !entry.value.reversal_of && !entry.value.source_type && can('accounting:post'));
const refresh = async (e) => { entry.value = e?.lines ? e : await accountingApi.entry(entry.value.id); load(); };
const postIt = () => act(detailError, () => accountingApi.postEntry(entry.value.id), refresh);
async function reverseIt() {
  const reason = prompt(t('accounting.entries.reversePrompt', { n: entry.value.number }));
  if (reason === null) return;
  await act(detailError, () => accountingApi.reverseEntry(entry.value.id, { reason, date: today() }), (r) => refresh(r));
}
async function deleteDraft() {
  if (!confirm(t('accounting.entries.deleteDraft'))) return;
  await act(detailError, () => accountingApi.deleteEntry(entry.value.id), () => { entry.value = null; load(); });
}

// ---------- New manual entry ----------
const form = ref(null);
const formError = ref('');
const tps = ref({});        // third parties by kind, loaded when an account needs one
const blank = () => ({ account: '', label: '', debit: '', credit: '', third_party_id: '' });
function newEntry(from = null) {
  formError.value = '';
  form.value = from
    ? { id: from.id, journal_code: from.journal_code, entry_date: from.entry_date, label: from.label, reference: from.reference ?? '',
      lines: from.lines.map((l) => ({ account: l.account_code, label: l.label ?? '', debit: l.debit || '', credit: l.credit || '', third_party_id: l.third_party_id ?? '' })) }
    : { journal_code: 'OD', entry_date: today(), label: '', reference: '', lines: [blank(), blank()] };
  entry.value = null;
}
const kindOf = (code) => byCode.value.get(code)?.third_party_kind;
async function needTps(line) {
  const kind = kindOf(line.account);
  if (kind && !tps.value[kind]) tps.value[kind] = (await accountingApi.thirdParties({ kind })).rows;
}
const totals = computed(() => (form.value?.lines ?? []).reduce((s, l) => ({ d: s.d + (Number(l.debit) || 0), c: s.c + (Number(l.credit) || 0) }), { d: 0, c: 0 }));
const balanced = computed(() => totals.value.d > 0 && totals.value.d === totals.value.c);
async function save(post) {
  formError.value = '';
  const body = { ...form.value, post, lines: form.value.lines.filter((l) => l.account && (Number(l.debit) || Number(l.credit))) };
  await act(formError, () => (form.value.id ? accountingApi.updateEntry(form.value.id, body) : accountingApi.createEntry(body)), async (e) => {
    if (post && form.value.id) await accountingApi.postEntry(e.id);
    form.value = null;
    load();
    openEntry(e.id);
  });
}

async function exportList(format) {
  const all = await accountingApi.entries({ ...filters, search: search.value || undefined });
  await exportRows(format, `ecritures-${filters.from || 'all'}-${filters.to || 'all'}`, all, [
    ['number', t('accounting.common.number')], ['entry_date', t('common.date')], ['journal_code', t('accounting.common.journal')], ['label', t('accounting.common.label')],
    ['reference', t('common.reference')], ['accounts', t('accounting.entries.accounts')], ['total', t('accounting.common.amountFcfa')], ['status', t('common.status'), statusLabel]]);
}
</script>

<template>
  <section>
    <PageHeader :title="t('accounting.entries.title')" :subtitle="t('accounting.entries.subtitle')">
      <ExportMenu @export="exportList" />
      <button v-if="can('accounting:write')" class="btn primary" @click="newEntry()"><AppIcon name="plus" />{{ t('accounting.entries.new') }}</button>
    </PageHeader>
    <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>

    <div class="card">
      <div class="toolbar filters">
        <label class="search"><AppIcon name="search" size="16" /><input v-model="search" type="search" :placeholder="t('accounting.entries.search')" /></label>
        <select v-model="filters.journal_code" :aria-label="t('accounting.common.journal')">
          <option value="">{{ t('accounting.entries.allJournals') }}</option>
          <option v-for="j in journals" :key="j.code" :value="j.code">{{ j.code }} — {{ accLabel(j) }}</option>
        </select>
        <select v-model="filters.status" :aria-label="t('common.status')">
          <option value="">{{ t('accounting.entries.allStatuses') }}</option>
          <option value="posted">{{ statusLabel('posted') }}</option><option value="draft">{{ statusLabel('draft') }}</option>
        </select>
        <label class="inline-field"><span class="muted small">{{ t('common.from') }}</span><input v-model="filters.from" type="date" /></label>
        <label class="inline-field"><span class="muted small">{{ t('common.to') }}</span><input v-model="filters.to" type="date" /></label>
      </div>
      <div class="table-wrap" :class="{ 'is-loading': loading && rows.length }">
        <table class="table">
          <thead><tr><th>{{ t('accounting.common.number') }}</th><th>{{ t('common.date') }}</th><th>{{ t('accounting.common.label') }}</th><th>{{ t('accounting.entries.accounts') }}</th><th class="num">{{ t('common.amount') }}</th><th>{{ t('common.status') }}</th></tr></thead>
          <tbody>
            <tr v-for="e in rows" :key="e.id" class="clickable" @click="openEntry(e.id)">
              <td><span class="mono">{{ e.number ?? t('accounting.entries.draftN', { id: e.id }) }}</span><div class="muted small">{{ e.journal_code }}</div></td>
              <td>{{ fmtDate(e.entry_date) }}</td>
              <td class="wrap"><div class="strong">{{ e.label }}</div><div v-if="e.reference" class="muted small">{{ e.reference }}</div></td>
              <td class="mono small">{{ e.accounts }}</td>
              <td class="num"><b>{{ num(e.total) }}</b></td>
              <td><StatusBadge :value="e.status" :label="statusLabel(e.status)" /><div v-if="e.reversed_by" class="muted small">{{ t('accounting.entries.reversed') }}</div></td>
            </tr>
          </tbody>
        </table>
        <div v-if="!loading && !rows.length" class="empty"><AppIcon name="inbox" size="32" /><p>{{ t('accounting.common.nothing') }}</p></div>
      </div>
      <PaginationBar v-if="total" v-model:page="page" v-model:page-size="pageSize" :total="total" :total-pages="totalPages" />
    </div>

    <!-- Entry detail -->
    <SlideOver v-if="entry" :title="entry.number ?? t('accounting.entries.draftN', { id: entry.id })" @close="entry = null">
      <div v-if="detailError" class="alert"><AppIcon name="alert" />{{ detailError }}</div>
      <p class="strong">{{ entry.label }}</p>
      <p class="muted small">
        {{ journalLabel(entry.journal_code) }} · {{ fmtDate(entry.entry_date) }}<template v-if="entry.reference"> · {{ entry.reference }}</template><br />
        {{ t('accounting.entries.by', { who: entry.created_by, at: fmtDateTime(entry.created_at) }) }}
        <template v-if="entry.posted_at"> · {{ t('accounting.entries.postedBy', { who: entry.posted_by, at: fmtDateTime(entry.posted_at) }) }}</template>
      </p>
      <p v-if="entry.source_type" class="pill">{{ t(`accounting.source.${entry.source_type}`, entry.source_type) }} #{{ entry.source_id }}</p>
      <p v-if="entry.reversal_of_number" class="muted small">{{ t('accounting.entries.reverses', { n: entry.reversal_of_number }) }}</p>
      <p v-if="entry.reversed_by_number" class="muted small">{{ t('accounting.entries.reversedBy', { n: entry.reversed_by_number }) }}</p>
      <table class="table compact">
        <thead><tr><th>{{ t('accounting.common.account') }}</th><th class="num">{{ t('accounting.common.debit') }}</th><th class="num">{{ t('accounting.common.credit') }}</th></tr></thead>
        <tbody>
          <tr v-for="l in entry.lines" :key="l.id">
            <td class="wrap"><b class="mono">{{ l.account_code }}</b> {{ accLabel({ label: l.account_label, label_en: l.account_label_en }) }}
              <div v-if="l.third_party_name" class="muted small">{{ l.third_party_code }} — {{ l.third_party_name }}</div>
              <div v-if="l.label" class="muted small">{{ l.label }}</div>
              <div v-if="l.due_date" class="muted small">{{ t('accounting.common.due', { date: fmtDate(l.due_date) }) }}</div></td>
            <td class="num">{{ dc(l.debit) }}</td><td class="num">{{ dc(l.credit) }}</td>
          </tr>
        </tbody>
        <tfoot><tr><td>{{ t('common.total') }}</td><td class="num">{{ num(entry.total) }}</td><td class="num">{{ num(entry.total) }}</td></tr></tfoot>
      </table>
      <p v-if="entry.hash" class="muted small mono hash">#{{ entry.posted_seq }} · {{ entry.hash.slice(0, 16) }}…</p>
      <template #footer>
        <template v-if="entry.status === 'draft'">
          <button v-if="can('accounting:write')" class="btn secondary" @click="deleteDraft">{{ t('common.delete') }}</button>
          <button v-if="can('accounting:write')" class="btn secondary" @click="newEntry(entry)">{{ t('common.edit') }}</button>
          <button v-if="can('accounting:post')" class="btn primary" @click="postIt"><AppIcon name="check" />{{ t('accounting.entries.post') }}</button>
        </template>
        <button v-if="canReverse" class="btn secondary" @click="reverseIt"><AppIcon name="refresh" />{{ t('accounting.entries.reverse') }}</button>
      </template>
    </SlideOver>

    <!-- New / edit draft -->
    <SlideOver v-if="form" :title="form.id ? t('accounting.entries.editDraft') : t('accounting.entries.new')" @close="form = null">
      <div v-if="formError" class="alert"><AppIcon name="alert" />{{ formError }}</div>
      <div class="form-grid">
        <label class="field"><span>{{ t('accounting.common.journal') }}</span>
          <select v-model="form.journal_code"><option v-for="j in journals.filter((x) => x.code !== 'AN')" :key="j.code" :value="j.code">{{ j.code }} — {{ accLabel(j) }}</option></select></label>
        <label class="field"><span>{{ t('common.date') }}</span><input v-model="form.entry_date" type="date" /></label>
        <label class="field wide"><span>{{ t('accounting.common.label') }}<b class="req">*</b></span><input v-model="form.label" required /></label>
        <label class="field wide"><span>{{ t('accounting.entries.voucher') }}</span><input v-model="form.reference" /></label>
      </div>
      <datalist id="acc-list"><option v-for="a in accounts" :key="a.code" :value="a.code">{{ accLabel(a) }}</option></datalist>
      <h3 class="sub-title">{{ t('accounting.entries.lines') }}</h3>
      <div v-for="(l, i) in form.lines" :key="i" class="entry-line">
        <input v-model="l.account" list="acc-list" class="mono" :placeholder="t('accounting.common.account')" @change="needTps(l)" />
        <input v-model.number="l.debit" type="number" min="0" class="amount-input" :placeholder="t('accounting.common.debit')" @input="l.debit && (l.credit = '')" />
        <input v-model.number="l.credit" type="number" min="0" class="amount-input" :placeholder="t('accounting.common.credit')" @input="l.credit && (l.debit = '')" />
        <button class="icon-btn danger" :aria-label="t('common.remove')" @click="form.lines.splice(i, 1)"><AppIcon name="x" size="16" /></button>
        <span class="muted small line-hint">{{ accLabel(byCode.get(l.account)) || (l.account ? t('accounting.entries.unknownAccount') : '') }}</span>
        <select v-if="kindOf(l.account)" v-model="l.third_party_id" class="line-tp">
          <option value="">{{ t('accounting.entries.chooseThirdParty') }}</option>
          <option v-for="p in tps[kindOf(l.account)] ?? []" :key="p.id" :value="p.id">{{ p.code }} — {{ p.name }}</option>
        </select>
        <input v-model="l.label" class="line-label" :placeholder="t('accounting.entries.lineLabel')" />
      </div>
      <button class="btn secondary sm" @click="form.lines.push(blank())"><AppIcon name="plus" size="16" />{{ t('accounting.entries.addLine') }}</button>
      <p class="fee-line" :class="{ 'text-danger': !balanced }">
        <span>{{ t('accounting.common.debit') }} <b>{{ num(totals.d) }}</b> · {{ t('accounting.common.credit') }} <b>{{ num(totals.c) }}</b></span>
        <span>{{ balanced ? t('accounting.entries.balanced') : t('accounting.entries.gap', { n: num(totals.d - totals.c) }) }}</span>
      </p>
      <template #footer>
        <button class="btn secondary" @click="form = null">{{ t('common.cancel') }}</button>
        <button class="btn secondary" :disabled="!balanced" @click="save(false)">{{ t('accounting.entries.saveDraft') }}</button>
        <button v-if="can('accounting:post')" class="btn primary" :disabled="!balanced" @click="save(true)">{{ t('accounting.entries.saveAndPost') }}</button>
      </template>
    </SlideOver>
  </section>
</template>

<style scoped>
.clickable { cursor: pointer; }
.compact td, .compact th { padding: .5rem .6rem; }
.entry-line { display: grid; grid-template-columns: 1fr 110px 110px 32px; gap: .35rem; margin-bottom: .75rem; align-items: center; }
.line-hint, .line-tp, .line-label { grid-column: 1 / -1; }
.hash { margin-top: .75rem; word-break: break-all; }
</style>
