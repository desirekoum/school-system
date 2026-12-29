<script setup>
import { ref, onMounted, onUnmounted } from 'vue';
import AppIcon from '../components/AppIcon.vue';
import ReportCardTable from '../components/ReportCardTable.vue';
import { classesApi } from '../api/http';
import { useAuth } from '../composables/useAuth';
import SchoolBrand from '../components/SchoolBrand.vue';
import PoweredBy from '../components/PoweredBy.vue';
import { t, fmtDate } from '../i18n';

/**
 * Every report card of a class, one per printed page (CSS `break-after: page`), printed in a single job.
 * Before printing, a card too tall for its A4 sheet is scaled down, so its signatures stay on the same page.
 * Open to the principal, the office, and the homeroom teacher of this class (the API checks it too).
 */
const props = defineProps({ id: String });
const { canPrintCards } = useAuth();
const data = ref(null);
const error = ref('');

onMounted(async () => {
  try {
    data.value = await classesApi.reportCards(props.id);
    if (!canPrintCards(data.value.class.homeroom_teacher_id)) error.value = t('pages.forbidden.title');
  } catch (e) {
    error.value = e.message;
  }
});
const today = fmtDate(new Date().toISOString().slice(0, 10), { day: 'numeric', month: 'long', year: 'numeric' });
const print = () => window.print();

// Printable height of an A4 sheet with 10 mm margins, in CSS px, with 2% headroom for printer rounding
const PAGE_HEIGHT = (297 - 20) * (96 / 25.4) * 0.98;
const root = ref(null);
const pageStyle = document.createElement('style');
pageStyle.textContent = '@page { size: A4 portrait; margin: 10mm; }';

// For the Print button and Ctrl+P alike. The print layout can't be measured, so `.printing` applies it on screen first.
function fitCards() {
  root.value?.classList.add('printing');
  for (const card of root.value?.querySelectorAll('.print-card') ?? []) {
    card.style.zoom = '';
    const h = card.getBoundingClientRect().height;
    if (h > PAGE_HEIGHT) card.style.zoom = String(Math.floor((PAGE_HEIGHT / h) * 1000) / 1000);
  }
}
function unfitCards() {
  root.value?.classList.remove('printing');
  for (const card of root.value?.querySelectorAll('.print-card') ?? []) card.style.zoom = '';
}
onMounted(() => {
  document.head.appendChild(pageStyle); // only while this page is open: other printouts keep their own setup
  window.addEventListener('beforeprint', fitCards);
  window.addEventListener('afterprint', unfitCards);
});
onUnmounted(() => {
  pageStyle.remove();
  window.removeEventListener('beforeprint', fitCards);
  window.removeEventListener('afterprint', unfitCards);
});
</script>

<template>
  <section ref="root">
    <div class="row-actions no-print cards-bar">
      <RouterLink :to="`/classes/${id}?tab=results`" class="btn secondary">{{ t('common.back') }}</RouterLink>
      <span v-if="data" class="muted">{{ t('grades.cardsTitle', { name: data.class.name }) }} · {{ t('grades.cardsCount', { n: data.cards.length }) }}</span>
      <button v-if="data?.cards.length && !error" class="btn primary" @click="print"><AppIcon name="printer" />{{ t('grades.printCards') }}</button>
    </div>

    <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
    <div v-else-if="!data" class="card empty">{{ t('common.loading') }}</div>
    <div v-else-if="!data.cards.length" class="card empty">{{ t('grades.noStudentsCards') }}</div>

    <template v-else>
      <article v-for="c in data.cards" :key="c.student.id" class="card print-card">
        <header class="receipt-head">
          <SchoolBrand />
          <div class="right">
            <p class="receipt-title">{{ t('grades.reportCard') }}</p>
            <p class="muted small">{{ t('common.academicYear') }} {{ data.class.academic_year }}</p>
          </div>
        </header>
        <dl class="info">
          <div><dt>{{ t('common.student') }}</dt><dd>{{ c.student.last_name }} {{ c.student.first_name }}</dd></div>
          <div><dt>{{ t('fields.matricule') }}</dt><dd>{{ c.student.matricule }}</dd></div>
          <div><dt>{{ t('common.class') }}</dt><dd>{{ data.class.name }}</dd></div>
          <div><dt>{{ t('grades.homeroomTeacher') }}</dt><dd>{{ data.class.homeroom_teacher ?? '—' }}</dd></div>
        </dl>
        <ReportCardTable :card="c" />
        <div class="remarks">
          <span class="muted small">{{ t('grades.conduct') }}</span>
        </div>
        <footer class="signatures">
          <div><span class="muted small">{{ t('grades.homeroomSignature') }}</span></div>
          <div><span class="muted small">{{ t('grades.principalSignature') }}</span></div>
          <div><span class="muted small">{{ t('grades.parentSignature') }}</span></div>
        </footer>
        <p class="muted small printed">{{ t('grades.printedOn', { date: today }) }}</p>
        <PoweredBy class="card-powered" />
      </article>
    </template>
  </section>
</template>

<style scoped>
.cards-bar { margin-bottom: 1rem; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: .75rem; }
.print-card { padding: 1.25rem 1.5rem; margin-bottom: 1.5rem; display: grid; gap: .9rem; }
.print-card :deep(.table-wrap) { overflow: visible; }
.remarks { border: 1px solid var(--border); border-radius: var(--radius-sm); padding: .5rem .75rem; min-height: 64px; }
.signatures { display: grid; grid-template-columns: repeat(3, 1fr); gap: 1rem; }
.signatures > div { border-top: 1px solid var(--border); padding-top: .4rem; min-height: 56px; }
.printed { text-align: right; margin: 0; }
@media (max-width: 640px) { .signatures { grid-template-columns: 1fr; } }
/* Printed layout, set by fitCards() so that what is measured is what is printed. A flex column of (almost) the
   sheet's height puts "Powered by" at the bottom of the page. */
.printing .print-card { width: 190mm; min-height: 268mm; display: flex; flex-direction: column; gap: .6rem; margin: 0; padding: 0; border: none; box-shadow: none; }
.printing .print-card > * { flex: none; }
.printing .print-card .receipt-head { padding-bottom: .5rem; margin-bottom: .25rem; }
.printing .print-card .card-powered { margin-top: auto; }
.printing .print-card :deep(dl.info) { grid-template-columns: repeat(4, minmax(0, 1fr)); padding: 0 0 .25rem; gap: .5rem 1rem; }
/* Fit the 13 columns on an A4 portrait page: smaller type, tight cells, course names may wrap */
.printing .print-card :deep(.table.report) { font-size: 8.5pt; }
.printing .print-card :deep(.table.report th), .printing .print-card :deep(.table.report td) { padding: .2rem .25rem; white-space: nowrap; }
.printing .print-card :deep(.table.report td:first-child), .printing .print-card :deep(.table.report th:first-child) { white-space: normal; }
.printing .print-card :deep(.card-foot) { padding: .4rem .5rem; }
.printing .signatures { grid-template-columns: repeat(3, 1fr); }
@media print {
  /* One student per sheet, never split; the last one doesn't push an empty page */
  .print-card { break-after: page; break-inside: avoid; }
  .print-card:last-child { break-after: auto; }
}
</style>
