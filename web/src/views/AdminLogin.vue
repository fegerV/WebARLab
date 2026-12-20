<script setup lang="ts">
import {onMounted, ref} from 'vue'
import {useRouter} from 'vue-router'
import {api} from '../api/client'

const router = useRouter()
const username = ref('admin')
const password = ref('')
const error = ref('')
const loading = ref(false)
const hasAdmin = ref(true)

onMounted(async () => {
  try {
    const status = await api.status()
    hasAdmin.value = status.hasAdmin
    if (hasAdmin.value) {
      await api.me()
      router.replace('/admin')
    }
  } catch {
    // Not signed in, stay on the form.
  }
})

async function submit() {
  error.value = ''
  loading.value = true
  try {
    await api.login(username.value.trim(), password.value)
    router.replace('/admin')
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Ошибка входа'
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="player-start">
    <form class="player-card panel" @submit.prevent="submit">
      <h1 style="margin-bottom: 6px">V-Portal <span style="color: var(--accent)">WebAR Lab</span></h1>
      <p class="muted small" style="margin-bottom: 18px">Панель управления AR-проектами</p>

      <div v-if="!hasAdmin" class="alert warn">
        Администратор не создан. Задайте ADMIN_PASSWORD в файле .env и перезапустите сервер.
      </div>

      <div v-else>
        <div class="field" style="text-align: left">
          <label for="username">Логин</label>
          <input id="username" v-model="username" autocomplete="username" />
        </div>
        <div class="field" style="text-align: left">
          <label for="password">Пароль</label>
          <input id="password" v-model="password" type="password" autocomplete="current-password" />
        </div>
        <div v-if="error" class="alert" style="margin-bottom: 12px">{{ error }}</div>
        <button class="btn-primary" style="width: 100%" :disabled="loading || !password">
          {{ loading ? 'Вход…' : 'Войти' }}
        </button>
      </div>
    </form>
  </div>
</template>
