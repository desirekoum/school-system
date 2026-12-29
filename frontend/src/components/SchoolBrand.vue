<script setup>
import { useSchool } from '../composables/useSchool';
import logo from '../assets/logo.png';

/** School logo and name at the top of a report. SchoolDoc's own brand stands in until the school fills them in. */
const { school } = useSchool();
</script>

<template>
  <div class="brand school-brand">
    <template v-if="school.name || school.logo">
      <img v-if="school.logo" :src="school.logo" alt="" />
      <div><b>{{ school.name }}</b><slot /></div>
    </template>
    <template v-else><img :src="logo" alt="" /><div><span>School<b>Doc</b></span><slot /></div></template>
  </div>
</template>
