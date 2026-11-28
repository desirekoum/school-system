import { ref } from 'vue';
import { t, locale } from '../i18n';

/** Shared helpers of the OHADA accounting pages */

// Signed amount without the currency (tables of figures): 1 250 000 / −35 000
const nf = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
export const num = (n) => (n == null || n === '' ? '—' : nf.format(Math.round(n)));
// Debit / credit cells stay empty when zero, like a paper ledger
export const dc = (n) => (n ? nf.format(n) : '');
export const thisMonth = () => new Date().toISOString().slice(0, 7);
export const prevMonth = () => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); };

// Account label in the current language (the chart is stored in French and English)
export const accLabel = (a) => (locale.value === 'en' ? a?.label_en || a?.label : a?.label) ?? '';
export const lineLabel = (l) => (locale.value === 'en' ? l?.label_en || l?.label : l?.label) ?? '';
export const statusLabel = (s) => t(`accounting.status.${s}`);

export const JOURNAL_CODES = ['VT', 'AC', 'CA', 'BQ', 'MM', 'PA', 'OD', 'AN'];
export const FEE_KINDS = ['registration', 'exam', 'uniform', 'transport', 'canteen', 'activity', 'insurance', 'other'];
export const DISCOUNT_KINDS = ['scholarship', 'sibling', 'staff', 'merit', 'other'];
export const CONTRACTS = ['permanent', 'fixed_term', 'vacataire'];
export const TAX_KINDS = ['vat', 'withholding', 'payroll', 'social', 'patente'];

/**
 * Small async state for a page section: data, loading, error and run(fn).
 * run() keeps the previous data while reloading and turns API errors into a message.
 */
export function useAsync(initial = null) {
  const data = ref(initial);
  const loading = ref(false);
  const error = ref('');
  async function run(fn) {
    loading.value = true;
    error.value = '';
    try {
      data.value = await fn();
      return data.value;
    } catch (e) {
      error.value = e.message;
      return null;
    } finally {
      loading.value = false;
    }
  }
  return { data, loading, error, run };
}

/** Runs an action (post, approve, pay…), reports its error in `error`, then calls `after` */
export async function act(error, fn, after) {
  error.value = '';
  try {
    const r = await fn();
    if (after) await after(r);
    return r;
  } catch (e) {
    error.value = e.message;
    return null;
  }
}
