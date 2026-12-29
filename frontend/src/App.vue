<script setup>
import { ref, computed, watch } from 'vue';
import { useRoute } from 'vue-router';
import AppIcon from './components/AppIcon.vue';
import UserMenu from './components/UserMenu.vue';
import SchoolBrand from './components/SchoolBrand.vue';
import PoweredBy from './components/PoweredBy.vue';
import LanguageSwitch from './components/LanguageSwitch.vue';
import { t } from './i18n';
import logo from './assets/logo.png';
import { useAuth } from './composables/useAuth';
import { useSchool } from './composables/useSchool';
import { academicYearsApi } from './api/http';

const nav = [
  { group: 'overview', items: [{ to: '/', label: 'dashboard', icon: 'dashboard', exact: true }] },
  { group: 'people', items: [
    { to: '/students', perm: 'students:read', label: 'students', icon: 'students' },
    { to: '/teachers', perm: 'staff:read', label: 'teachers', icon: 'teachers' },
  ] },
  { group: 'academics', items: [
    { to: '/academic-years', perm: 'academics:read', label: 'academicYears', icon: 'calendar' },
    { to: '/registrations', perm: 'registrations:read', label: 'registrations', icon: 'registrations' },
    { to: '/classes', perm: 'academics:read', label: 'classes', icon: 'classes' },
    { to: '/courses', perm: 'academics:read', label: 'courses', icon: 'courses' },
    { to: '/timetable', perm: 'academics:read', label: 'timetable', icon: 'grid' },
    { to: '/attendance', perm: ['attendance:take', 'attendance:read', 'attendance:manage'], label: 'attendance', icon: 'userCheck', exact: true },
    { to: '/attendance/reports', perm: ['attendance:read', 'attendance:take'], label: 'attendanceReports', icon: 'chart' },
  ] },
  { group: 'finances', items: [
    { to: '/finances', perm: 'finance:read', label: 'tuition', icon: 'wallet', exact: true },
    { to: '/finances/payments', perm: 'finance:read', label: 'payments', icon: 'receipt' },
    { to: '/finances/sales', perm: 'sales:read', label: 'sales', icon: 'cart' },
    { to: '/finances/items', perm: 'items:read', label: 'items', icon: 'tag' },
    { to: '/finances/expenses', perm: 'expenses:read', label: 'expenses', icon: 'expense' },
    { to: '/finances/reports', perm: 'reports:read', label: 'financialReports', icon: 'chart' },
  ] },
  // Shown only when the OHADA accounting module is on (EDITION=ohada or ACCOUNTING_ENABLED=true in the backend .env)
  { group: 'accounting', feature: 'accounting', items: [
    { to: '/accounting', perm: ['accounting:read', 'audit:read'], label: 'accDashboard', icon: 'book', exact: true },
    { to: '/accounting/entries', perm: ['accounting:read', 'audit:read'], label: 'accEntries', icon: 'list' },
    { to: '/accounting/ledger', perm: ['accounting:read', 'audit:read'], label: 'accLedger', icon: 'scale' },
    { to: '/accounting/receivables', perm: ['accounting:read', 'receivables:write', 'cash:operate'], label: 'accReceivables', icon: 'wallet' },
    { to: '/accounting/treasury', perm: ['accounting:read', 'treasury:write', 'cash:operate'], label: 'accTreasury', icon: 'bank' },
    { to: '/accounting/purchases', perm: ['accounting:read', 'purchases:write', 'purchases:approve'], label: 'accPurchases', icon: 'cart' },
    { to: '/accounting/payroll', perm: 'payroll:read', label: 'accPayroll', icon: 'teachers' },
    { to: '/accounting/assets', perm: ['accounting:read', 'assets:write'], label: 'accAssets', icon: 'building' },
    { to: '/accounting/budgets', perm: ['accounting:read', 'budget:write', 'budget:approve'], label: 'accBudget', icon: 'target' },
    { to: '/accounting/taxes', perm: ['accounting:read', 'taxes:write'], label: 'accTaxes', icon: 'percent' },
    { to: '/accounting/statements', perm: ['accounting:read', 'audit:read'], label: 'accStatements', icon: 'chart' },
    { to: '/accounting/accounts', perm: ['accounting:read', 'audit:read'], label: 'accChart', icon: 'sheet' },
    { to: '/accounting/settings', perm: ['accounting:read', 'audit:read'], label: 'accSettings', icon: 'settings' },
  ] },
  { group: 'administration', items: [{ to: '/users', perm: 'users:manage', label: 'users', icon: 'shield' }] },
];

// Only the pages the role can open; a group with no page left is hidden
const { user, can, hasFeature } = useAuth();
const visibleNav = computed(() => nav
  .filter((g) => !g.feature || hasFeature(g.feature))
  .map((g) => ({ ...g, items: g.items.filter((i) => !i.perm || can(i.perm)) }))
  .filter((g) => g.items.length));

// Collapsible groups (all but "overview"): the collapsed ones are kept in localStorage,
// and the group holding the current page is always opened on navigation
const COLLAPSED_KEY = 'schooldoc.nav.collapsed';
const collapsed = ref(new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]')));
const isCollapsible = (g) => g.group !== 'overview';
const isOpen = (g) => !isCollapsible(g) || !collapsed.value.has(g.group);
function setCollapsed(group, value) {
  const next = new Set(collapsed.value);
  value ? next.add(group) : next.delete(group);
  collapsed.value = next; // new Set so the ref change triggers reactivity
  localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
}
const toggleGroup = (g) => setCollapsed(g.group, isOpen(g));

// Academic year shown in the top bar: the one marked current in the database,
// else guessed from the date (the school year starts in September, month index 8)
const now = new Date();
const startYear = now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
const academicYear = ref(`${startYear}-${startYear + 1}`);
watch(user, async (u) => {
  if (!u) return;
  try { academicYear.value = (await academicYearsApi.current())?.name ?? academicYear.value; } catch { /* keep the guess */ }
}, { immediate: true });

// School name and logo of the reports, loaded once signed in (without them, reports show SchoolDoc's brand)
const { loadSchool } = useSchool();
watch(() => user.value?.id, (id) => id && loadSchool().catch(() => {}), { immediate: true });

// Mobile: sidebar is an off-canvas drawer, closed on every navigation
const open = ref(false);
const route = useRoute();
watch(() => route.fullPath, () => (open.value = false));
watch([() => route.path, visibleNav], () => {
  const current = visibleNav.value.find((g) => g.items.some((i) => (i.exact ? route.path === i.to : route.path.startsWith(i.to))));
  if (current && collapsed.value.has(current.group)) setCollapsed(current.group, false);
}, { immediate: true });
// Sign-in and change-password pages are shown without the sidebar
const bare = computed(() => route.meta.public || route.meta.bare);
</script>

<template>
  <RouterView v-if="bare" />
  <div v-else class="layout" :class="{ 'nav-open': open, 'paged-foot': !route.meta.ownHeader }">
    <aside class="sidebar">
      <RouterLink to="/" class="brand">
        <img :src="logo" :alt="t('nav.logoAlt')" />
        <span>School<b>Doc</b></span>
      </RouterLink>
      <nav>
        <div v-for="g in visibleNav" :key="g.group" class="nav-group" :class="{ collapsed: !isOpen(g) }">
          <button v-if="isCollapsible(g)" type="button" class="nav-title nav-toggle"
                  :aria-expanded="isOpen(g)" :aria-controls="`nav-${g.group}`" @click="toggleGroup(g)">
            <span>{{ t(`nav.${g.group}`) }}</span><AppIcon name="chevronDown" size="14" class="nav-chevron" />
          </button>
          <p v-else class="nav-title">{{ t(`nav.${g.group}`) }}</p>
          <!-- grid-rows 0fr/1fr animates the height without measuring it -->
          <div :id="`nav-${g.group}`" class="nav-items">
            <div class="nav-items-inner">
              <!-- exact match for "/" and "/finances", so they aren't highlighted on their sub-pages -->
              <RouterLink v-for="i in g.items" :key="i.to" :to="i.to" class="nav-link"
                          :exact-active-class="i.exact ? 'active' : ''"
                          :active-class="i.exact ? '' : 'active'">
                <AppIcon :name="i.icon" />{{ t(`nav.${i.label}`) }}
              </RouterLink>
            </div>
          </div>
        </div>
      </nav>
    </aside>
    <div class="backdrop" @click="open = false" />

    <div class="main">
      <!-- Top bar: menu button and logo on mobile; academic year and the user menu on the right -->
      <header class="topbar">
        <button class="icon-btn menu-btn" :aria-label="t('nav.openMenu')" @click="open = true"><AppIcon name="menu" /></button>
        <RouterLink to="/" class="brand mobile-brand"><img :src="logo" alt="" /><span>School<b>Doc</b></span></RouterLink>
        <div class="topbar-right">
          <component :is="can('academics:read') ? 'RouterLink' : 'span'" to="/academic-years" class="year-chip" :title="t('common.academicYear')">
            <AppIcon name="calendar" size="16" />
            <span class="year-label">{{ t('common.academicYear') }}</span>
            <b>{{ academicYear.replace('-', '–') }}</b>
          </component>
          <LanguageSwitch />
          <UserMenu />
        </div>
      </header>
      <main class="content">
        <!-- Print only. Receipts, payslips and report cards (meta.ownHeader) carry their own header and footer -->
        <div v-if="!route.meta.ownHeader" class="print-only letterhead"><SchoolBrand /></div>
        <RouterView v-slot="{ Component }">
          <Transition name="fade" mode="out-in"><component :is="Component" :key="route.fullPath" /></Transition>
        </RouterView>
      </main>
      <template v-if="!route.meta.ownHeader">
        <div class="print-foot-space" aria-hidden="true"><div /></div>
        <PoweredBy class="print-only print-foot" />
      </template>
      <footer class="app-footer">{{ t('common.footer', { year: now.getFullYear() }) }}</footer>
    </div>
  </div>
</template>
