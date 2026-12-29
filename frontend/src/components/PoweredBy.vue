<script setup>
import logo from '../assets/logo.png';
import { t } from '../i18n';
</script>

<template>
  <p class="powered-by"><img :src="logo" alt="" />{{ t('common.poweredBy') }}</p>
</template>
