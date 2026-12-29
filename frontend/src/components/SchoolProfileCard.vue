<script setup>
import { ref, computed } from 'vue';
import AppIcon from './AppIcon.vue';
import { useAuth } from '../composables/useAuth';
import { useSchool } from '../composables/useSchool';
import { fileToLogo } from '../utils/image';
import { t } from '../i18n';

/** School name and logo printed on the reports. Read-only without academics:write. */
const { can } = useAuth();
const { school, loadSchool, saveSchool } = useSchool();

const name = ref('');
const logo = ref(undefined); // undefined = unchanged, null = removed, data URL = new one
const ready = ref(false);    // no saving until the current values are known, or they would be overwritten
const saving = ref(false);
const saved = ref(false);
const error = ref('');
const shown = computed(() => (logo.value === undefined ? school.value.logo : logo.value));

loadSchool().then(() => { name.value = school.value.name; ready.value = true; }, (e) => { error.value = e.message; });

async function pick(event) {
  const file = event.target.files[0];
  event.target.value = ''; // so the same file can be picked again
  if (!file) return;
  error.value = '';
  saved.value = false;
  try { logo.value = await fileToLogo(file); } catch { error.value = t('years.logoInvalid'); }
}
function removeLogo() {
  logo.value = null;
  saved.value = false;
}

async function submit() {
  saving.value = true;
  saved.value = false;
  error.value = '';
  try {
    await saveSchool({ name: name.value, logo: logo.value });
    name.value = school.value.name;
    logo.value = undefined;
    saved.value = true;
  } catch (e) {
    error.value = e.message;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <form class="card no-print school-card" @submit.prevent="submit">
    <div class="card-header">
      <div><h2>{{ t('years.school') }}</h2><p class="muted small">{{ t('years.schoolHelp') }}</p></div>
    </div>
    <div class="card-body">
      <div v-if="error" class="alert"><AppIcon name="alert" />{{ error }}</div>
      <div class="school-row">
        <div class="logo-box">
          <img v-if="shown" :src="shown" :alt="t('years.schoolLogo')" />
          <span v-else class="muted small">{{ t('years.noLogo') }}</span>
        </div>
        <div class="school-fields">
          <label class="field"><span>{{ t('years.schoolName') }}<b class="req">*</b></span>
            <input v-model="name" required maxlength="120" :disabled="!ready || !can('academics:write')" @input="saved = false" /></label>
          <div v-if="can('academics:write')" class="row-actions">
            <label class="btn secondary sm upload">
              <AppIcon name="upload" size="14" />{{ shown ? t('years.changeLogo') : t('years.uploadLogo') }}
              <input type="file" accept="image/png,image/jpeg,image/webp" :disabled="!ready" @change="pick" />
            </label>
            <button v-if="shown" type="button" class="btn secondary sm" @click="removeLogo"><AppIcon name="trash" size="14" />{{ t('years.removeLogo') }}</button>
            <button type="submit" class="btn primary sm" :disabled="!ready || saving">{{ saving ? t('common.saving') : t('common.save') }}</button>
            <span v-if="saved" class="muted small" role="status">{{ t('years.schoolSaved') }}</span>
          </div>
        </div>
      </div>
    </div>
  </form>
</template>

<style scoped>
.school-card { margin-bottom: 1.5rem; }
.school-row { display: flex; gap: 1.25rem; align-items: center; flex-wrap: wrap; }
.logo-box { width: 110px; height: 110px; flex: none; display: grid; place-items: center; padding: .5rem; text-align: center; border: 1px dashed var(--border); border-radius: var(--radius-sm); }
.logo-box img { max-width: 92px; max-height: 92px; object-fit: contain; }
.school-fields { flex: 1; min-width: 240px; display: grid; gap: .75rem; }
.school-fields .row-actions { flex-wrap: wrap; }
/* The file input is invisible but still focusable, so the upload works from the keyboard */
.upload { position: relative; overflow: hidden; }
.upload input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.upload:focus-within { outline: 2px solid var(--primary); outline-offset: 2px; }
</style>
