<script setup>
import { onMounted, onBeforeUnmount } from 'vue';
import AppIcon from './AppIcon.vue';
import SchoolBrand from './SchoolBrand.vue';
import PoweredBy from './PoweredBy.vue';
import { t } from '../i18n';

// Side panel for forms. <Teleport> renders it under <body> so it overlays the whole layout.
// wide: for tables (budget vs actual, reports) that need more room than a form
// ownHeader: the content prints its own school header and footer (one per letter)
defineProps({ title: String, wide: Boolean, ownHeader: Boolean });
const emit = defineEmits(['close']);

const onKey = (e) => e.key === 'Escape' && emit('close');
onMounted(() => document.addEventListener('keydown', onKey));
onBeforeUnmount(() => document.removeEventListener('keydown', onKey));
</script>

<template>
  <Teleport to="body">
    <div class="overlay" @click.self="emit('close')">
      <aside class="slide-over" :class="{ wide }" role="dialog" :aria-label="title">
        <header>
          <h2>{{ title }}</h2>
          <button class="icon-btn" :aria-label="t('common.close')" @click="emit('close')"><AppIcon name="x" /></button>
        </header>
        <div class="slide-body">
          <div v-if="!ownHeader" class="print-only letterhead"><SchoolBrand /></div>
          <slot />
          <PoweredBy v-if="!ownHeader" class="print-only" />
        </div>
        <footer><slot name="footer" /></footer>
      </aside>
    </div>
  </Teleport>
</template>
