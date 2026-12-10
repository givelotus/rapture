<template>
  <button
    v-if="$status.loaded"
    type="button"
    @click="$router.push({ path: '/' })"
  >
    {{ $t('app.title') }}
  </button>
</template>
