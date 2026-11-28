<script setup>
import { ref, computed, watch } from 'vue';
import PageHeader from '../../components/PageHeader.vue';
import SlideOver from '../../components/SlideOver.vue';
import StatusBadge from '../../components/StatusBadge.vue';
import AppIcon from '../../components/AppIcon.vue';
import { accountingApi } from '../../api/http';
import { money, today } from '../../config/finance';
import { num, statusLabel, useAsync, act } from '../../config/accounting';
import { useAuth } from '../../composables/useAuth';
import { t, fmtDate, fmtDateTime } from '../../i18n';

/** Treasury: cash registers (brouillard, billetage), banks and Mobile Money, reconciliation, internal transfers */
const { can } = useAuth();
const canTreasury = computed(() => can('treasury:write'));
const tab = ref('accounts');
const error = ref('');
const accounts = useAsync([]);
const loadAccounts = () => accounts.run(() => accountingApi.treasuryAccounts());
loadAccounts();
const cashRegisters = computed(() => accounts.data.value.filter((a) => a.kind === 'cash' && a.is_active));
const nonCash = computed(() => accounts.data.value.filter((a) => a.kind !== 'cash' && a.is_active));

// ---------- Accounts and transfers ----------
const accForm = ref(null);
const saveAccount = () => act(error, () => accountingApi.createTreasuryAccount(accForm.value), () => { accForm.value = null; loadAccounts(); });
const trForm = ref(null);
const saveTransfer = () => act(error, () => accountingApi.transfer(trForm.value), () => { trForm.value = null; loadAccounts(); });

// ---------- Cash sessions ----------
const sessions = useAsync({ sessions: [], denominations: [] });
const loadSessions = () => sessions.run(() => accountingApi.sessions());
const openSession = (a) => act(error, () => accountingApi.openSession({ treasury_account_id: a.id }), () => { loadSessions(); loadAccounts(); });
const closing = ref(null);
async function startClose(s) {
  error.value = '';
  const cur = await accountingApi.session(s.id);
  closing.value = { session: cur, counts: Object.fromEntries(sessions.data.value.denominations.map((d) => [d, ''])), notes: '', confirm: false };
}
const counted = computed(() => Object.entries(closing.value?.counts ?? {}).reduce((s, [d, n]) => s + Number(d) * (Number(n) || 0), 0));
const difference = computed(() => counted.value - (closing.value?.session.expected_now ?? 0));
const closeSession = () => act(error, () => accountingApi.closeSession(closing.value.session.id, {
  denominations: closing.value.counts, notes: closing.value.notes, confirm_difference: closing.value.confirm,
}), () => { closing.value = null; loadSessions(); loadAccounts(); });

// ---------- Bank / Mobile Money reconciliation ----------
const statements = useAsync([]);
const loadStatements = () => statements.run(() => accountingApi.statements());
const stmt = ref(null);
const openStatement = async (id) => { error.value = ''; stmt.value = await accountingApi.statement(id); };
const stForm = ref(null);
const newStatement = () => { error.value = ''; stForm.value = { treasury_account_id: nonCash.value[0]?.id ?? '', statement_date: today(), reference: '', opening_balance: 0, closing_balance: 0, lines: [{ op_date: today(), label: '', amount: '', reference: '' }] }; };
const stSum = computed(() => (stForm.value?.lines ?? []).reduce((s, l) => s + (Number(l.amount) || 0), 0));
const saveStatement = () => act(error, () => accountingApi.createStatement({ ...stForm.value, lines: stForm.value.lines.filter((l) => l.label && Number(l.amount)) }),
  (r) => { stForm.value = null; loadStatements(); openStatement(r.id); });
const autoMatch = () => act(error, () => accountingApi.autoMatch(stmt.value.id), () => openStatement(stmt.value.id));
const matchWith = ref({});
const match = (line) => act(error, () => accountingApi.matchLine(stmt.value.id, { statement_line_id: line.id, line_id: matchWith.value[line.id] }), (r) => (stmt.value = r));
async function book(line) {
  const account = prompt(t('accounting.treasury.bookPrompt', { label: line.label, amount: num(line.amount) }), line.amount < 0 ? '631' : '');
  if (!account) return;
  await act(error, () => accountingApi.bookLine(stmt.value.id, { statement_line_id: line.id, account, label: line.label }), (r) => (stmt.value = r));
}
const candidatesFor = (line) => (stmt.value?.book_unmatched ?? []).filter((b) => b.amount === line.amount).concat((stmt.value?.book_unmatched ?? []).filter((b) => b.amount !== line.amount));

watch(tab, (v) => ({ sessions: loadSessions, reconciliation: loadStatements, accounts: loadAccounts })[v](), { immediate: false });
</script>

<template>
  <section>
    <PageHeader :title="t('accounting.treasury.title')" :subtitle="t('accounting.treasury.subtitle')">
      <template v-if="tab === 'accounts' && canTreasury">
        <button class="btn secondary" @click="trForm = { from_account: '', to_account: '', amount: '', date: today(), reference: '', label: '' }"><AppIcon name="refresh" />{{ t('accounting.treasury.transfer') }}</button>
        <button class="btn primary" @click="accForm = { kind: 'mobile_money', name: '', operator: '', number: '' }"><AppIcon name="plus" />{{ t('accounting.treasury.newAccount') }}</button>
      </template>
      <button v-if="tab === 'reconciliation' && canTreasury" class="btn primary" @click="newStatement"><AppIcon name="plus" />{{ t('accounting.treasury.newStatement') }}</button>
    </PageHeader>
    <div class="tabs-bar">
      <button v-for="k in ['accounts', 'sessions', 'reconciliation']" :key="k" :class="{ active: tab === k }" @click="tab = k">{{ t(`accounting.treasury.tab.${k}`) }}</button>
    </div>
    <div v-if="error && !accForm && !trForm && !closing && !stForm && !stmt" class="alert"><AppIcon name="alert" />{{ error }}</div>

    <!-- Accounts -->
    <div v-if="tab === 'accounts'" class="occ-grid">
      <div v-for="a in accounts.data.value" :key="a.id" class="card kpi" :class="{ voided: !a.is_active }">
        <div class="kpi-top"><span class="stat-icon"><AppIcon :name="a.kind === 'cash' ? 'wallet' : a.kind === 'bank' ? 'bank' : 'phone'" size="20" /></span>
          <span class="pill">{{ t(`accounting.treasury.kind.${a.kind}`) }}</span></div>
        <p class="strong">{{ a.name }}</p>
        <p class="muted small mono">{{ a.account_code }} · {{ a.journal_code }}<template v-if="a.number"> · {{ a.number }}</template></p>
        <p class="stat-value" :class="a.balance < 0 ? 'text-danger' : ''">{{ money(a.balance) }}</p>
        <RouterLink :to="{ path: '/accounting/ledger', query: { account: a.account_code } }" class="link">{{ t('accounting.treasury.movements') }}</RouterLink>
      </div>
    </div>

    <!-- Cash sessions -->
    <template v-if="tab === 'sessions'">
      <div class="card">
        <div class="card-header"><h2>{{ t('accounting.treasury.registers') }}</h2></div>
        <ul class="list">
          <li v-for="a in cashRegisters" :key="a.id">
            <span><b>{{ a.name }}</b> · {{ money(a.balance) }}</span>
            <button v-if="!a.open_session_id && (can('cash:operate') || canTreasury)" class="btn primary sm" @click="openSession(a)">{{ t('accounting.treasury.openSession') }}</button>
            <span v-else-if="a.open_session_id" class="pill">{{ t('accounting.dash.sessionOpen') }}</span>
          </li>
        </ul>
      </div>
      <div class="card">
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>{{ t('accounting.treasury.register') }}</th><th>{{ t('accounting.treasury.opened') }}</th><th>{{ t('accounting.treasury.closed') }}</th><th class="num">{{ t('accounting.treasury.expected') }}</th><th class="num">{{ t('accounting.treasury.counted') }}</th><th class="num">{{ t('accounting.treasury.difference') }}</th><th /></tr></thead>
            <tbody>
              <tr v-for="s in sessions.data.value.sessions" :key="s.id">
                <td>{{ s.register }}<div><StatusBadge :value="s.status" /></div></td>
                <td>{{ fmtDateTime(s.opened_at) }}<div class="muted small">{{ s.opened_by }}</div></td>
                <td>{{ fmtDateTime(s.closed_at) }}<div class="muted small">{{ s.closed_by }}</div></td>
                <td class="num">{{ s.expected != null ? num(s.expected) : '' }}</td><td class="num">{{ s.counted != null ? num(s.counted) : '' }}</td>
                <td class="num" :class="{ 'text-danger': s.difference < 0, 'text-success': s.difference > 0 }">{{ s.difference ? num(s.difference) : '' }}</td>
                <td class="right"><button v-if="s.status === 'open'" class="btn primary sm" @click="startClose(s)">{{ t('accounting.treasury.closeSession') }}</button></td>
              </tr>
            </tbody>
          </table>
          <div v-if="!sessions.data.value.sessions.length" class="empty"><p>{{ t('accounting.treasury.noSession') }}</p></div>
        </div>
      </div>
    </template>

    <!-- Reconciliation -->
    <div v-if="tab === 'reconciliation'" class="card">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>{{ t('common.date') }}</th><th>{{ t('accounting.treasury.account') }}</th><th>{{ t('common.reference') }}</th><th class="num">{{ t('accounting.treasury.closingBalance') }}</th><th>{{ t('accounting.treasury.toMatch') }}</th></tr></thead>
          <tbody>
            <tr v-for="s in statements.data.value" :key="s.id" class="clickable" @click="openStatement(s.id)">
              <td>{{ fmtDate(s.statement_date) }}</td><td>{{ s.account_name }} <span class="muted small mono">{{ s.account_code }}</span></td><td>{{ s.reference }}</td>
              <td class="num">{{ num(s.closing_balance) }}</td>
              <td><StatusBadge :value="s.unmatched ? 'unmatched' : 'matched'" :label="s.unmatched ? t('accounting.treasury.nToMatch', { n: s.unmatched }) : statusLabel('matched')" /></td>
            </tr>
          </tbody>
        </table>
        <div v-if="!statements.data.value.length" class="empty"><p>{{ t('accounting.treasury.noStatement') }}</p></div>
      </div>
    </div>

    <!-- Statement detail: état de rapprochement -->
    <SlideOver v-if="stmt" :title="t('accounting.treasury.statementOf', { account: stmt.account_name, date: fmtDate(stmt.statement_date) })" @close="stmt = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <div class="money-grid">
        <div><span class="muted small">{{ t('accounting.treasury.bookBalance') }}</span><b>{{ num(stmt.reconciliation.book_balance) }}</b></div>
        <div><span class="muted small">{{ t('accounting.treasury.statementBalance') }}</span><b>{{ num(stmt.reconciliation.statement_balance) }}</b></div>
        <div><span class="muted small">{{ t('accounting.treasury.difference') }}</span><b :class="stmt.reconciliation.difference ? 'text-danger' : 'text-success'">{{ num(stmt.reconciliation.difference) }}</b></div>
      </div>
      <p class="muted small">{{ t('accounting.treasury.reconHelp', { books: num(stmt.reconciliation.in_books_only), bank: num(stmt.reconciliation.on_statement_only) }) }}</p>
      <h3 class="sub-title">{{ t('accounting.treasury.statementLines') }}</h3>
      <div v-for="l in stmt.lines" :key="l.id" class="recon-line">
        <div><b>{{ l.label }}</b><div class="muted small">{{ fmtDate(l.op_date) }} {{ l.reference }}</div></div>
        <b class="num" :class="l.amount < 0 ? 'text-danger' : ''">{{ num(l.amount) }}</b>
        <span v-if="l.line_id" class="text-success small"><AppIcon name="check" size="14" /> {{ l.entry_number }}</span>
        <div v-else-if="canTreasury" class="recon-actions">
          <select v-model="matchWith[l.id]"><option value="">{{ t('accounting.treasury.chooseBookLine') }}</option>
            <option v-for="b in candidatesFor(l)" :key="b.id" :value="b.id">{{ fmtDate(b.entry_date) }} · {{ num(b.amount) }} · {{ b.label }}</option></select>
          <button class="btn secondary sm" :disabled="!matchWith[l.id]" @click="match(l)">{{ t('accounting.treasury.match') }}</button>
          <button class="btn secondary sm" @click="book(l)">{{ t('accounting.treasury.book') }}</button>
        </div>
      </div>
      <template #footer>
        <button v-if="canTreasury" class="btn primary" @click="autoMatch"><AppIcon name="link" />{{ t('accounting.treasury.autoMatch') }}</button>
      </template>
    </SlideOver>

    <!-- Close a session with the note and coin count -->
    <SlideOver v-if="closing" :title="t('accounting.treasury.closeOf', { name: closing.session.register })" @close="closing = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <div class="money-grid">
        <div><span class="muted small">{{ t('accounting.treasury.openingBalance') }}</span><b>{{ num(closing.session.opening_balance) }}</b></div>
        <div><span class="muted small">{{ t('accounting.treasury.receiptsPayouts') }}</span><b>+{{ num(closing.session.receipts) }} / −{{ num(closing.session.payouts) }}</b></div>
        <div><span class="muted small">{{ t('accounting.treasury.expected') }}</span><b>{{ num(closing.session.expected_now) }}</b></div>
      </div>
      <h3 class="sub-title">{{ t('accounting.treasury.billetage') }}</h3>
      <div class="billetage">
        <label v-for="d in sessions.data.value.denominations" :key="d" class="inline-field"><span class="mono">{{ num(d) }} ×</span>
          <input v-model.number="closing.counts[d]" type="number" min="0" class="qty-input" /><span class="muted small">{{ num(d * (closing.counts[d] || 0)) }}</span></label>
      </div>
      <p class="fee-line"><span>{{ t('accounting.treasury.counted') }} <b>{{ money(counted) }}</b></span>
        <span :class="difference < 0 ? 'text-danger' : difference > 0 ? 'text-success' : ''">{{ t('accounting.treasury.difference') }} <b>{{ money(difference) }}</b></span></p>
      <label class="field"><span>{{ t('accounting.treasury.notes') }}<b v-if="difference" class="req">*</b></span><input v-model="closing.notes" /></label>
      <label v-if="error && difference" class="check"><input v-model="closing.confirm" type="checkbox" />{{ t('accounting.treasury.confirmDifference') }}</label>
      <template #footer>
        <button class="btn secondary" @click="closing = null">{{ t('common.cancel') }}</button>
        <button class="btn primary" @click="closeSession">{{ t('accounting.treasury.closeSession') }}</button>
      </template>
    </SlideOver>

    <!-- New statement -->
    <SlideOver v-if="stForm" :title="t('accounting.treasury.newStatement')" @close="stForm = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <div class="form-grid">
        <label class="field wide"><span>{{ t('accounting.treasury.account') }}</span><select v-model="stForm.treasury_account_id"><option v-for="a in nonCash" :key="a.id" :value="a.id">{{ a.name }}</option></select></label>
        <label class="field"><span>{{ t('accounting.treasury.statementDate') }}</span><input v-model="stForm.statement_date" type="date" /></label>
        <label class="field"><span>{{ t('common.reference') }}</span><input v-model="stForm.reference" /></label>
        <label class="field"><span>{{ t('accounting.treasury.openingBalance') }}</span><input v-model.number="stForm.opening_balance" type="number" /></label>
        <label class="field"><span>{{ t('accounting.treasury.closingBalance') }}</span><input v-model.number="stForm.closing_balance" type="number" /></label>
      </div>
      <h3 class="sub-title">{{ t('accounting.treasury.statementLines') }}</h3>
      <p class="muted small">{{ t('accounting.treasury.linesHelp') }}</p>
      <div v-for="(l, i) in stForm.lines" :key="i" class="inline-form add-line">
        <input v-model="l.op_date" type="date" /><input v-model="l.label" :placeholder="t('accounting.common.label')" />
        <input v-model.number="l.amount" type="number" class="amount-input" :placeholder="t('common.amount')" />
        <button class="icon-btn danger" :aria-label="t('common.remove')" @click="stForm.lines.splice(i, 1)"><AppIcon name="x" size="16" /></button>
      </div>
      <button class="btn secondary sm" @click="stForm.lines.push({ op_date: stForm.statement_date, label: '', amount: '', reference: '' })"><AppIcon name="plus" size="16" />{{ t('accounting.entries.addLine') }}</button>
      <p class="fee-line" :class="{ 'text-danger': stForm.opening_balance + stSum !== stForm.closing_balance }">
        {{ t('accounting.treasury.checkSum', { o: num(stForm.opening_balance), s: num(stSum), c: num(stForm.opening_balance + stSum) }) }}</p>
      <template #footer>
        <button class="btn secondary" @click="stForm = null">{{ t('common.cancel') }}</button>
        <button class="btn primary" @click="saveStatement">{{ t('common.save') }}</button>
      </template>
    </SlideOver>

    <!-- New treasury account -->
    <SlideOver v-if="accForm" :title="t('accounting.treasury.newAccount')" @close="accForm = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <form id="tacc-form" class="form-grid" @submit.prevent="saveAccount">
        <label class="field"><span>{{ t('accounting.treasury.kindLabel') }}</span><select v-model="accForm.kind"><option v-for="k in ['cash', 'bank', 'mobile_money']" :key="k" :value="k">{{ t(`accounting.treasury.kind.${k}`) }}</option></select></label>
        <label class="field"><span>{{ t('common.name') }}<b class="req">*</b></span><input v-model="accForm.name" required /></label>
        <label v-if="accForm.kind !== 'cash'" class="field"><span>{{ t('accounting.treasury.operator') }}</span><input v-model="accForm.operator" placeholder="MTN, Orange, Airtel, Afriland…" /></label>
        <label v-if="accForm.kind !== 'cash'" class="field"><span>{{ t('accounting.treasury.number') }}</span><input v-model="accForm.number" /></label>
      </form>
      <p class="muted small">{{ t('accounting.treasury.newAccountHelp') }}</p>
      <template #footer>
        <button class="btn secondary" @click="accForm = null">{{ t('common.cancel') }}</button>
        <button type="submit" form="tacc-form" class="btn primary">{{ t('common.save') }}</button>
      </template>
    </SlideOver>

    <!-- Internal transfer -->
    <SlideOver v-if="trForm" :title="t('accounting.treasury.transfer')" @close="trForm = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <p class="muted small">{{ t('accounting.treasury.transferHelp') }}</p>
      <form id="tr-form" class="form-grid" @submit.prevent="saveTransfer">
        <label class="field"><span>{{ t('common.from') }}</span><select v-model="trForm.from_account" required><option v-for="a in accounts.data.value" :key="a.id" :value="a.account_code">{{ a.name }} ({{ money(a.balance) }})</option></select></label>
        <label class="field"><span>{{ t('common.to') }}</span><select v-model="trForm.to_account" required><option v-for="a in accounts.data.value" :key="a.id" :value="a.account_code">{{ a.name }}</option></select></label>
        <label class="field"><span>{{ t('accounting.common.amountFcfa') }}<b class="req">*</b></span><input v-model.number="trForm.amount" type="number" min="1" required /></label>
        <label class="field"><span>{{ t('common.date') }}</span><input v-model="trForm.date" type="date" /></label>
        <label class="field wide"><span>{{ t('common.reference') }}</span><input v-model="trForm.reference" /></label>
      </form>
      <template #footer>
        <button class="btn secondary" @click="trForm = null">{{ t('common.cancel') }}</button>
        <button type="submit" form="tr-form" class="btn primary">{{ t('accounting.treasury.doTransfer') }}</button>
      </template>
    </SlideOver>
  </section>
</template>

<style scoped>
.clickable { cursor: pointer; }
.billetage { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: .5rem; margin-bottom: 1rem; }
.recon-line { display: grid; grid-template-columns: 1fr auto; gap: .35rem .75rem; padding: .6rem 0; border-bottom: 1px solid var(--gray-100); }
.recon-actions { grid-column: 1 / -1; display: flex; gap: .35rem; flex-wrap: wrap; }
.recon-actions select { flex: 1; min-width: 180px; }
</style>
