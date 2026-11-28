<script setup>
import { ref, computed, watch } from 'vue';
import PageHeader from '../../components/PageHeader.vue';
import SlideOver from '../../components/SlideOver.vue';
import StatusBadge from '../../components/StatusBadge.vue';
import AppIcon from '../../components/AppIcon.vue';
import { accountingApi } from '../../api/http';
import { money, METHODS, today } from '../../config/finance';
import { num, statusLabel, useAsync, act } from '../../config/accounting';
import { useAuth } from '../../composables/useAuth';
import { t, fmtDate } from '../../i18n';

/**
 * Purchases with segregation of duties: the bursar / accountant requests, the principal approves (never the requester),
 * then the invoice is posted (AC journal) and paid from the treasury.
 */
const { can, user } = useAuth();
const canWrite = computed(() => can('purchases:write'));
const canApprove = computed(() => can('purchases:approve'));
const tab = ref('invoices');
const status = ref('');
const error = ref('');

const suppliers = useAsync([]);
const loadSuppliers = () => suppliers.run(() => accountingApi.suppliers());
const invoices = useAsync([]);
const loadInvoices = () => invoices.run(() => accountingApi.supplierInvoices(status.value ? { status: status.value } : {}));
const orders = useAsync([]);
const loadOrders = () => orders.run(() => accountingApi.orders(status.value ? { status: status.value } : {}));
const reload = () => ({ invoices: loadInvoices, orders: loadOrders, suppliers: loadSuppliers })[tab.value]();
watch([tab, status], reload, { immediate: true });
loadSuppliers();

const mine = (row) => row.requested_by_id === user.value?.id;

// ---------- Supplier ----------
const supForm = ref(null);
const editSupplier = (s = null) => { error.value = ''; supForm.value = s ? { ...s } : { name: '', code: '', niu: '', rccm: '', phone: '', email: '', address: '', expense_account: '', withholding_rate: 0, is_active: true }; };
const saveSupplier = () => act(error, () => accountingApi.saveSupplier(supForm.value.id, supForm.value), () => { supForm.value = null; loadSuppliers(); });

// ---------- Purchase order ----------
const poForm = ref(null);
const newOrder = () => { error.value = ''; poForm.value = { supplier_id: '', order_date: today(), expected_date: '', description: '', lines: [{ description: '', account_code: '', quantity: 1, unit_price: '' }] }; };
const poTotal = computed(() => (poForm.value?.lines ?? []).reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unit_price) || 0), 0));
const saveOrder = () => act(error, () => accountingApi.createOrder(poForm.value), () => { poForm.value = null; loadOrders(); });
const order = ref(null);
const openOrder = async (id) => { error.value = ''; order.value = await accountingApi.order(id); };
const decide = (action) => act(error, () => accountingApi.decideOrder(order.value.id, action), (r) => { order.value = r; loadOrders(); });

// ---------- Supplier invoice ----------
const invForm = ref(null);
function newInvoice(fromOrder = null) {
  error.value = '';
  const sup = suppliers.data.value.find((s) => s.id === fromOrder?.supplier_id);
  invForm.value = { supplier_id: fromOrder?.supplier_id ?? '', po_id: fromOrder?.id ?? '', supplier_ref: '', invoice_date: today(), due_date: today(),
    description: fromOrder?.description ?? '', account_code: fromOrder?.lines?.[0]?.account_code ?? sup?.expense_account ?? '', amount_ht: fromOrder?.total ?? '',
    vat_rate: 0, withholding_rate: sup?.withholding_rate ?? 0, currency: 'XAF', currency_amount: '', exchange_rate: '' };
  order.value = null;
}
watch(() => invForm.value?.supplier_id, (id) => {
  const s = suppliers.data.value.find((x) => x.id === Number(id));
  if (s && invForm.value) { invForm.value.withholding_rate = s.withholding_rate; invForm.value.account_code ||= s.expense_account ?? ''; }
});
const invPreview = computed(() => {
  const f = invForm.value;
  if (!f) return {};
  const ht = f.currency === 'XAF' ? Number(f.amount_ht) || 0 : Math.round((Number(f.currency_amount) || 0) * (Number(f.exchange_rate) || 0));
  const vat = Math.round((ht * (Number(f.vat_rate) || 0)) / 100);
  const wh = Math.round((ht * (Number(f.withholding_rate) || 0)) / 100);
  return { ht, vat, ttc: ht + vat, wh, net: ht + vat - wh };
});
const saveInvoice = () => act(error, () => accountingApi.createSupplierInvoice({ ...invForm.value, po_id: invForm.value.po_id || null }), () => { invForm.value = null; tab.value = 'invoices'; loadInvoices(); });
const inv = ref(null);
const openInvoice = async (id) => { error.value = ''; inv.value = await accountingApi.supplierInvoice(id); payForm.value = null; };
const approve = () => act(error, () => accountingApi.approveSupplierInvoice(inv.value.id), (r) => { inv.value = r; loadInvoices(); });
async function reject() {
  const reason = prompt(t('accounting.purchases.rejectPrompt'));
  if (!reason?.trim()) return;
  await act(error, () => accountingApi.rejectSupplierInvoice(inv.value.id, reason), (r) => { inv.value = r; loadInvoices(); });
}
const payForm = ref(null);
const startPay = () => { payForm.value = { amount: inv.value.amount_ttc - inv.value.withholding - inv.value.paid, method: 'bank_transfer', reference: '', paid_at: today() }; };
const pay = () => act(error, () => accountingApi.paySupplierInvoice(inv.value.id, payForm.value), (r) => { inv.value = r; payForm.value = null; loadInvoices(); });
</script>

<template>
  <section>
    <PageHeader :title="t('accounting.purchases.title')" :subtitle="t('accounting.purchases.subtitle')">
      <button v-if="tab === 'invoices' && canWrite" class="btn primary" @click="newInvoice()"><AppIcon name="plus" />{{ t('accounting.purchases.newInvoice') }}</button>
      <button v-if="tab === 'orders' && canWrite" class="btn primary" @click="newOrder"><AppIcon name="plus" />{{ t('accounting.purchases.newOrder') }}</button>
      <button v-if="tab === 'suppliers' && canWrite" class="btn primary" @click="editSupplier()"><AppIcon name="plus" />{{ t('accounting.purchases.newSupplier') }}</button>
    </PageHeader>
    <div class="tabs-bar">
      <button v-for="k in ['invoices', 'orders', 'suppliers']" :key="k" :class="{ active: tab === k }" @click="tab = k; status = ''">{{ t(`accounting.purchases.tab.${k}`) }}</button>
    </div>
    <div v-if="error && !supForm && !poForm && !invForm && !order && !inv" class="alert"><AppIcon name="alert" />{{ error }}</div>

    <div class="card">
      <div v-if="tab !== 'suppliers'" class="toolbar filters">
        <select v-model="status" :aria-label="t('common.status')">
          <option value="">{{ t('accounting.entries.allStatuses') }}</option>
          <option v-for="s in tab === 'orders' ? ['draft', 'approved', 'received', 'rejected', 'cancelled'] : ['requested', 'approved', 'paid', 'rejected']" :key="s" :value="s">{{ statusLabel(s) }}</option>
        </select>
        <span v-if="canApprove" class="muted small">{{ t('accounting.purchases.approveHint') }}</span>
      </div>
      <div class="table-wrap">
        <table v-if="tab === 'invoices'" class="table">
          <thead><tr><th>{{ t('accounting.common.number') }}</th><th>{{ t('accounting.purchases.supplier') }}</th><th>{{ t('common.description') }}</th><th>{{ t('accounting.common.dueDate') }}</th><th class="num">{{ t('accounting.purchases.ttc') }}</th><th class="num">{{ t('accounting.purchases.remaining') }}</th><th>{{ t('common.status') }}</th></tr></thead>
          <tbody>
            <tr v-for="i in invoices.data.value" :key="i.id" class="clickable" @click="openInvoice(i.id)">
              <td class="mono">{{ i.number }}<div class="muted small">{{ i.supplier_ref }}</div></td><td>{{ i.supplier }}</td><td class="wrap">{{ i.description }}</td>
              <td :class="{ 'text-danger': i.overdue }">{{ fmtDate(i.due_date) }}</td><td class="num">{{ num(i.amount_ttc) }}</td><td class="num"><b>{{ i.remaining ? num(i.remaining) : '' }}</b></td>
              <td><StatusBadge :value="i.status" :label="statusLabel(i.status)" /></td>
            </tr>
          </tbody>
        </table>
        <table v-if="tab === 'orders'" class="table">
          <thead><tr><th>{{ t('accounting.common.number') }}</th><th>{{ t('common.date') }}</th><th>{{ t('accounting.purchases.supplier') }}</th><th>{{ t('common.description') }}</th><th class="num">{{ t('common.total') }}</th><th>{{ t('accounting.purchases.requestedBy') }}</th><th>{{ t('common.status') }}</th></tr></thead>
          <tbody>
            <tr v-for="o in orders.data.value" :key="o.id" class="clickable" @click="openOrder(o.id)">
              <td class="mono">{{ o.number }}</td><td>{{ fmtDate(o.order_date) }}</td><td>{{ o.supplier }}</td><td class="wrap">{{ o.description }}</td>
              <td class="num">{{ num(o.total) }}</td><td>{{ o.requested_by }}</td><td><StatusBadge :value="o.status" :label="statusLabel(o.status)" /></td>
            </tr>
          </tbody>
        </table>
        <table v-if="tab === 'suppliers'" class="table">
          <thead><tr><th>{{ t('accounting.common.code') }}</th><th>{{ t('common.name') }}</th><th>NIU</th><th>{{ t('accounting.purchases.expenseAccount') }}</th><th class="num">{{ t('accounting.purchases.withholding') }}</th><th class="num">{{ t('accounting.purchases.owed') }}</th><th /></tr></thead>
          <tbody>
            <tr v-for="s in suppliers.data.value" :key="s.id" :class="{ voided: !s.is_active }">
              <td class="mono">{{ s.code }}</td><td>{{ s.name }}<div class="muted small">{{ s.phone }} {{ s.email }}</div></td><td class="mono small">{{ s.niu }}</td>
              <td class="mono">{{ s.expense_account }}</td><td class="num">{{ s.withholding_rate }} %</td><td class="num"><b>{{ s.balance ? num(s.balance) : '' }}</b></td>
              <td class="right"><button v-if="canWrite" class="icon-btn" :title="t('common.edit')" @click="editSupplier(s)"><AppIcon name="edit" size="16" /></button></td>
            </tr>
          </tbody>
        </table>
        <div v-if="!({ invoices, orders, suppliers }[tab].data.value.length)" class="empty"><AppIcon name="inbox" size="32" /><p>{{ t('accounting.common.nothing') }}</p></div>
      </div>
    </div>

    <!-- Order detail -->
    <SlideOver v-if="order" :title="order.number" @close="order = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <p><b>{{ order.supplier }}</b> · {{ fmtDate(order.order_date) }} <StatusBadge :value="order.status" :label="statusLabel(order.status)" /></p>
      <p class="muted small">{{ order.description }} · {{ t('accounting.purchases.requestedByX', { who: order.requested_by }) }}<template v-if="order.approved_by"> · {{ t('accounting.purchases.approvedByX', { who: order.approved_by }) }}</template></p>
      <table class="table"><tbody>
        <tr v-for="l in order.lines" :key="l.id"><td>{{ l.description }} <span class="muted small mono">{{ l.account_code }}</span></td><td class="num">{{ l.quantity }} × {{ num(l.unit_price) }}</td><td class="num"><b>{{ num(l.amount) }}</b></td></tr>
      </tbody><tfoot><tr><td colspan="2">{{ t('common.total') }}</td><td class="num">{{ money(order.total) }}</td></tr></tfoot></table>
      <div v-if="order.budget_warnings?.length" class="alert warning"><AppIcon name="alert" />{{ t('accounting.purchases.budgetWarning', { n: order.budget_warnings.map((w) => `${w.account_prefix} (${w.budget})`).join(', ') }) }}</div>
      <template #footer>
        <template v-if="order.status === 'draft'">
          <button v-if="canWrite" class="btn secondary" @click="decide('cancel')">{{ t('accounting.purchases.cancel') }}</button>
          <template v-if="canApprove && order.requested_by_id !== user?.id">
            <button class="btn secondary" @click="decide('reject')">{{ t('accounting.purchases.reject') }}</button>
            <button class="btn primary" @click="decide('approve')"><AppIcon name="check" />{{ t('accounting.purchases.approve') }}</button>
          </template>
        </template>
        <template v-if="order.status === 'approved' && canWrite">
          <button class="btn secondary" @click="decide('receive')">{{ t('accounting.purchases.received') }}</button>
          <button class="btn primary" @click="newInvoice(order)">{{ t('accounting.purchases.invoiceIt') }}</button>
        </template>
      </template>
    </SlideOver>

    <!-- Invoice detail -->
    <SlideOver v-if="inv" :title="inv.number" @close="inv = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <p><b>{{ inv.supplier }}</b> <StatusBadge :value="inv.status" :label="statusLabel(inv.status)" /></p>
      <p class="muted small">{{ inv.description }} · {{ t('accounting.purchases.ref') }} {{ inv.supplier_ref || '—' }} · {{ fmtDate(inv.invoice_date) }} → {{ fmtDate(inv.due_date) }}</p>
      <div class="money-grid">
        <div><span class="muted small">{{ t('accounting.purchases.ht') }}</span><b>{{ num(inv.amount_ht) }}</b></div>
        <div><span class="muted small">{{ t('accounting.purchases.vat') }}</span><b>{{ num(inv.vat) }}</b></div>
        <div><span class="muted small">{{ t('accounting.purchases.withholding') }}</span><b>{{ num(inv.withholding) }}</b></div>
        <div><span class="muted small">{{ t('accounting.purchases.ttc') }}</span><b>{{ num(inv.amount_ttc) }}</b></div>
        <div><span class="muted small">{{ t('accounting.purchases.paid') }}</span><b>{{ num(inv.paid) }}</b></div>
        <div><span class="muted small">{{ t('accounting.purchases.remaining') }}</span><b>{{ num(inv.amount_ttc - inv.withholding - inv.paid) }}</b></div>
      </div>
      <p class="muted small">{{ t('accounting.purchases.requestedByX', { who: inv.requested_by }) }}<template v-if="inv.approved_by"> · {{ t('accounting.purchases.approvedByX', { who: inv.approved_by }) }}</template>
        <template v-if="inv.entry_number"> · {{ inv.entry_number }}</template><template v-if="inv.reject_reason"> · {{ inv.reject_reason }}</template></p>
      <p v-if="inv.currency !== 'XAF'" class="muted small">{{ inv.currency_amount }} {{ inv.currency }} × {{ inv.exchange_rate }}</p>
      <div v-if="inv.budget_warnings?.length" class="alert warning"><AppIcon name="alert" />{{ t('accounting.purchases.budgetWarning', { n: inv.budget_warnings.map((w) => `${w.account_prefix} (${w.budget})`).join(', ') }) }}</div>
      <p v-if="inv.status === 'requested' && canApprove && mine(inv)" class="muted small">{{ t('accounting.purchases.notYourOwn') }}</p>
      <form v-if="payForm" id="pay-form" class="form-grid" @submit.prevent="pay">
        <label class="field"><span>{{ t('accounting.common.amountFcfa') }}</span><input v-model.number="payForm.amount" type="number" min="1" /></label>
        <label class="field"><span>{{ t('common.date') }}</span><input v-model="payForm.paid_at" type="date" :max="today()" /></label>
        <label class="field"><span>{{ t('common.method') }}</span><select v-model="payForm.method"><option v-for="m in METHODS" :key="m.value" :value="m.value">{{ m.label }}</option></select></label>
        <label class="field"><span>{{ t('common.reference') }}<b v-if="payForm.method !== 'cash'" class="req">*</b></span><input v-model="payForm.reference" :required="payForm.method !== 'cash'" /></label>
      </form>
      <template #footer>
        <template v-if="inv.status === 'requested' && canApprove && !mine(inv)">
          <button class="btn secondary" @click="reject">{{ t('accounting.purchases.reject') }}</button>
          <button class="btn primary" @click="approve"><AppIcon name="check" />{{ t('accounting.purchases.approveAndPost') }}</button>
        </template>
        <template v-if="inv.status === 'approved' && canWrite">
          <button v-if="!payForm" class="btn primary" @click="startPay">{{ t('accounting.purchases.pay') }}</button>
          <button v-else type="submit" form="pay-form" class="btn primary">{{ t('accounting.purchases.recordPayment') }}</button>
        </template>
      </template>
    </SlideOver>

    <!-- New supplier invoice -->
    <SlideOver v-if="invForm" :title="t('accounting.purchases.newInvoice')" @close="invForm = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <form id="sinv-form" class="form-grid" @submit.prevent="saveInvoice">
        <label class="field wide"><span>{{ t('accounting.purchases.supplier') }}<b class="req">*</b></span>
          <select v-model="invForm.supplier_id" required><option value="">—</option><option v-for="s in suppliers.data.value.filter((x) => x.is_active)" :key="s.id" :value="s.id">{{ s.name }}</option></select></label>
        <label class="field wide"><span>{{ t('common.description') }}<b class="req">*</b></span><input v-model="invForm.description" required /></label>
        <label class="field"><span>{{ t('accounting.purchases.ref') }}</span><input v-model="invForm.supplier_ref" /></label>
        <label class="field"><span>{{ t('accounting.purchases.chargeAccount') }}<b class="req">*</b></span><input v-model="invForm.account_code" class="mono" required placeholder="6055 / 2442" /></label>
        <label class="field"><span>{{ t('accounting.purchases.invoiceDate') }}</span><input v-model="invForm.invoice_date" type="date" /></label>
        <label class="field"><span>{{ t('accounting.common.dueDate') }}</span><input v-model="invForm.due_date" type="date" :min="invForm.invoice_date" /></label>
        <label class="field"><span>{{ t('accounting.purchases.currency') }}</span><select v-model="invForm.currency"><option>XAF</option><option>EUR</option><option>USD</option></select></label>
        <label v-if="invForm.currency === 'XAF'" class="field"><span>{{ t('accounting.purchases.htFcfa') }}<b class="req">*</b></span><input v-model.number="invForm.amount_ht" type="number" min="1" required /></label>
        <template v-else>
          <label class="field"><span>{{ t('accounting.purchases.htIn', { c: invForm.currency }) }}<b class="req">*</b></span><input v-model.number="invForm.currency_amount" type="number" min="0" step="0.01" required /></label>
          <label class="field"><span>{{ t('accounting.purchases.rate') }}</span><input v-model.number="invForm.exchange_rate" type="number" min="0" step="0.001" :placeholder="invForm.currency === 'EUR' ? '655.957' : ''" /></label>
        </template>
        <label class="field"><span>{{ t('accounting.purchases.vatRate') }}</span><input v-model.number="invForm.vat_rate" type="number" min="0" step="0.01" /></label>
        <label class="field"><span>{{ t('accounting.purchases.withholdingRate') }}</span><input v-model.number="invForm.withholding_rate" type="number" min="0" step="0.1" /></label>
      </form>
      <p class="fee-line"><span>{{ t('accounting.purchases.ttc') }} <b>{{ money(invPreview.ttc) }}</b> − {{ t('accounting.purchases.withholding') }} {{ num(invPreview.wh) }}</span><span>{{ t('accounting.purchases.toPay') }} <b>{{ money(invPreview.net) }}</b></span></p>
      <p class="muted small">{{ t('accounting.purchases.workflowHelp') }}</p>
      <template #footer>
        <button class="btn secondary" @click="invForm = null">{{ t('common.cancel') }}</button>
        <button type="submit" form="sinv-form" class="btn primary">{{ t('accounting.purchases.submit') }}</button>
      </template>
    </SlideOver>

    <!-- New purchase order -->
    <SlideOver v-if="poForm" :title="t('accounting.purchases.newOrder')" @close="poForm = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <div class="form-grid">
        <label class="field wide"><span>{{ t('accounting.purchases.supplier') }}<b class="req">*</b></span>
          <select v-model="poForm.supplier_id"><option value="">—</option><option v-for="s in suppliers.data.value.filter((x) => x.is_active)" :key="s.id" :value="s.id">{{ s.name }}</option></select></label>
        <label class="field wide"><span>{{ t('common.description') }}</span><input v-model="poForm.description" /></label>
        <label class="field"><span>{{ t('common.date') }}</span><input v-model="poForm.order_date" type="date" /></label>
        <label class="field"><span>{{ t('accounting.purchases.expected') }}</span><input v-model="poForm.expected_date" type="date" /></label>
      </div>
      <h3 class="sub-title">{{ t('accounting.entries.lines') }}</h3>
      <div v-for="(l, i) in poForm.lines" :key="i" class="inline-form add-line">
        <input v-model="l.description" :placeholder="t('common.description')" /><input v-model="l.account_code" class="mono qty-input" placeholder="6055" />
        <input v-model.number="l.quantity" type="number" min="1" class="qty-input" /><input v-model.number="l.unit_price" type="number" min="0" class="amount-input" :placeholder="t('common.price')" />
        <button class="icon-btn danger" :aria-label="t('common.remove')" @click="poForm.lines.splice(i, 1)"><AppIcon name="x" size="16" /></button>
      </div>
      <button class="btn secondary sm" @click="poForm.lines.push({ description: '', account_code: '', quantity: 1, unit_price: '' })"><AppIcon name="plus" size="16" />{{ t('accounting.entries.addLine') }}</button>
      <p class="fee-line">{{ t('common.total') }} <b>{{ money(poTotal) }}</b></p>
      <template #footer>
        <button class="btn secondary" @click="poForm = null">{{ t('common.cancel') }}</button>
        <button class="btn primary" @click="saveOrder">{{ t('accounting.purchases.submit') }}</button>
      </template>
    </SlideOver>

    <!-- Supplier -->
    <SlideOver v-if="supForm" :title="supForm.id ? supForm.name : t('accounting.purchases.newSupplier')" @close="supForm = null">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <form id="sup-form" class="form-grid" @submit.prevent="saveSupplier">
        <label class="field wide"><span>{{ t('common.name') }}<b class="req">*</b></span><input v-model="supForm.name" required /></label>
        <label class="field"><span>{{ t('accounting.common.code') }}</span><input v-model="supForm.code" /></label>
        <label class="field"><span>NIU</span><input v-model="supForm.niu" /></label>
        <label class="field"><span>RCCM</span><input v-model="supForm.rccm" /></label>
        <label class="field"><span>{{ t('accounting.recv.phone') }}</span><input v-model="supForm.phone" /></label>
        <label class="field"><span>E-mail</span><input v-model="supForm.email" type="email" /></label>
        <label class="field"><span>{{ t('accounting.purchases.expenseAccount') }}</span><input v-model="supForm.expense_account" class="mono" /></label>
        <label class="field"><span>{{ t('accounting.purchases.withholdingRate') }}</span><input v-model.number="supForm.withholding_rate" type="number" min="0" max="100" step="0.1" /></label>
        <label class="field wide"><span>{{ t('accounting.purchases.address') }}</span><input v-model="supForm.address" /></label>
        <label class="check"><input v-model="supForm.is_active" type="checkbox" />{{ t('accounting.common.active') }}</label>
      </form>
      <p class="muted small">{{ t('accounting.purchases.withholdingHelp') }}</p>
      <template #footer>
        <button class="btn secondary" @click="supForm = null">{{ t('common.cancel') }}</button>
        <button type="submit" form="sup-form" class="btn primary">{{ t('common.save') }}</button>
      </template>
    </SlideOver>
  </section>
</template>

<style scoped>
.clickable { cursor: pointer; }
.alert.warning { background: #fff7e6; color: #8a5a00; border-color: #f3d19c; }
</style>
