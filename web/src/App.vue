<script setup lang="ts">
import {computed} from 'vue'
import {useRoute, useRouter} from 'vue-router'
import {api} from './api/client'

const route = useRoute()
const router = useRouter()
const plain = computed(() => route.meta.layout === 'plain')

async function logout() {
  await api.logout()
  router.push('/admin/login')
}
</script>

<template>
  <div :class="plain ? 'layout-plain' : ''">
    <header v-if="!plain" class="app-header">
      <RouterLink to="/admin" class="brand" style="color: var(--text)">V-Portal <span>WebAR Lab</span></RouterLink>
      <div class="spacer" />
      <RouterLink to="/admin" class="small">Проекты</RouterLink>
      <RouterLink to="/admin/engines" class="small">AR-движки</RouterLink>
      <RouterLink to="/admin/settings" class="small">Настройки</RouterLink>
      <RouterLink to="/lab" class="small">Лаборатория</RouterLink>
      <button class="btn-ghost small" @click="logout">Выйти</button>
    </header>
    <RouterView />
  </div>
</template>
