<script setup>
import { ref, computed, onMounted } from 'vue';
import PageHeader from '../../components/PageHeader.vue';
import SlideOver from '../../components/SlideOver.vue';
import AppIcon from '../../components/AppIcon.vue';
import { accountingApi } from '../../api/http';
import { accLabel, act } from '../../config/accounting';
import { useAuth } from '../../composables/useAuth';
import { t, locale } from '../../i18n';

/** SYSCOHADA révisé chart (classes 1–9) with the school's own sub-accounts */
const { can } = useAuth();
const accounts = ref([]);
const classes = ref({});
const cls = ref('1');
const search = ref('');
const error = ref('');
const load = async () => ({ accounts: accounts.value, classes: classes.value } = await accountingApi.accounts());
onMounted(load);

const shown = computed(() => {
  const s = search.value.trim().toLowerCase();
  return accounts.value.filter((a) => (s ? `${a.code} ${a.label} ${a.label_en}`.toLowerCase().includes(s) : String(a.class) === cls.value));
});
const className = (c) => (locale.value === 'en' ? classes.value[c]?.[1] : classes.value[c]?.[0]) ?? '';

const form = ref(null);
const openForm = () => { form.value = { code: '', label: '', label_en: '', third_party_kind: '' }; error.value = ''; };
const save = () => act(error, () => accountingApi.createAccount(form.value), () => { form.value = null; load(); });
const toggle = (a) => act(error, () => accountingApi.updateAccount(a.code, { is_active: !a.is_active }), load);
async function remove(a) {
  if (!confirm(t('accounting.chart.confirmDelete', { code: a.code }))) return;
  await act(error, () => accountingApi.deleteAccount(a.code), load);
}
</script>

<template>
  <section>
    <PageHeader :title="t('accounting.chart.title')" :subtitle="t('accounting.chart.subtitle')">
      <button v-if="can('accounting:write')" class="btn primary" @click="openForm"><AppIcon name="plus" />{{ t('accounting.chart.new') }}</button>
    </PageHeader>
    <div v-if="error && !form" class="alert"><AppIcon name="alert" />{{ error }}</div>
    <div class="tabs-bar">
      <button v-for="c in 9" :key="c" :class="{ active: cls === String(c) && !search }" @click="cls = String(c); search = ''">{{ t('accounting.common.classN', { n: c }) }}</button>
    </div>
    <div class="card">
      <div class="toolbar">
        <label class="search"><AppIcon name="search" size="16" /><input v-model="search" type="search" :placeholder="t('accounting.chart.search')" /></label>
        <span v-if="!search" class="muted small">{{ className(cls) }}</span>
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>{{ t('accounting.common.account') }}</th><th>{{ t('accounting.common.label') }}</th><th>{{ t('accounting.chart.subLedger') }}</th><th class="num">{{ t('accounting.chart.lines') }}</th><th /></tr></thead>
          <tbody>
            <tr v-for="a in shown" :key="a.code" :class="{ voided: !a.is_active }">
              <td :style="{ paddingLeft: `${0.6 + (a.code.length - 2) * 0.6}rem` }"><RouterLink :to="{ path: '/accounting/ledger', query: { account: a.code } }" class="mono strong">{{ a.code }}</RouterLink></td>
              <td class="wrap" :class="{ strong: a.code.length <= 2 }">{{ accLabel(a) }} <span v-if="a.is_custom" class="pill">{{ t('accounting.chart.custom') }}</span></td>
              <td>{{ a.third_party_kind ? t(`accounting.kind.${a.third_party_kind}`) : '' }}</td>
              <td class="num">{{ a.used || '' }}</td>
              <td class="right">
                <template v-if="can('accounting:write') && a.code.length > 2">
                  <button class="icon-btn" :title="a.is_active ? t('accounting.chart.deactivate') : t('accounting.chart.activate')" @click="toggle(a)"><AppIcon :name="a.is_active ? 'ban' : 'check'" size="16" /></button>
                  <button v-if="a.is_custom && !a.used" class="icon-btn danger" :title="t('common.delete')" @click="remove(a)"><AppIcon name="trash" size="16" /></button>
                </template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <SlideOver v-if="form" :title="t('accounting.chart.new')" @close="form = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <p class="muted small">{{ t('accounting.chart.newHelp') }}</p>
      <form id="acc-form" class="form-grid" @submit.prevent="save">
        <label class="field"><span>{{ t('accounting.common.account') }}<b class="req">*</b></span><input v-model="form.code" class="mono" pattern="[1-9][0-9]{1,11}" required placeholder="605210" /></label>
        <label class="field"><span>{{ t('accounting.chart.subLedger') }}</span>
          <select v-model="form.third_party_kind"><option value="">—</option><option v-for="k in ['student', 'supplier', 'employee', 'other']" :key="k" :value="k">{{ t(`accounting.kind.${k}`) }}</option></select></label>
        <label class="field wide"><span>{{ t('accounting.chart.labelFr') }}<b class="req">*</b></span><input v-model="form.label" required /></label>
        <label class="field wide"><span>{{ t('accounting.chart.labelEn') }}</span><input v-model="form.label_en" /></label>
      </form>
      <template #footer>
        <button class="btn secondary" @click="form = null">{{ t('common.cancel') }}</button>
        <button type="submit" form="acc-form" class="btn primary">{{ t('common.save') }}</button>
      </template>
    </SlideOver>
  </section>
</template>
