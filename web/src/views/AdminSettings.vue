<script setup lang="ts">
import {ref} from 'vue'
import {api} from '../api/client'

const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const saving = ref(false)
const error = ref('')
const success = ref('')

async function submit() {
  error.value = ''
  success.value = ''
  if (newPassword.value.length < 12) {
    error.value = 'Новый пароль должен быть не короче 12 символов'
    return
  }
  if (newPassword.value !== confirmPassword.value) {
    error.value = 'Новый пароль и подтверждение не совпадают'
    return
  }
  saving.value = true
  try {
    await api.changePassword(currentPassword.value, newPassword.value)
    success.value =
      'Пароль изменён. Остальные сессии завершены, проекты, цели и QR-коды сохранены. Текущая сессия продлена.'
    currentPassword.value = ''
    newPassword.value = ''
    confirmPassword.value = ''
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Не удалось изменить пароль'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <main class="container">
    <h1>Настройки</h1>

    <section class="panel" style="max-width: 560px">
      <h2>Смена пароля администратора</h2>
      <p class="small muted">
        Пароль меняется в базе данных без удаления проектов и файлов. Не удаляйте
        <span class="mono">data/app.db</span>: для сброса пароля используйте этот раздел, а для
        резервного копирования — штатный скрипт backup.
      </p>
      <form @submit.prevent="submit">
        <div class="field">
          <label for="current-password">Текущий пароль</label>
          <input id="current-password" v-model="currentPassword" type="password" autocomplete="current-password" />
        </div>
        <div class="field">
          <label for="new-password">Новый пароль (не короче 12 символов)</label>
          <input id="new-password" v-model="newPassword" type="password" autocomplete="new-password" />
        </div>
        <div class="field">
          <label for="confirm-password">Подтверждение нового пароля</label>
          <input id="confirm-password" v-model="confirmPassword" type="password" autocomplete="new-password" />
        </div>
        <div v-if="error" class="alert" style="margin-bottom: 12px">{{ error }}</div>
        <div v-if="success" class="alert warn" style="margin-bottom: 12px">{{ success }}</div>
        <button class="btn-primary" :disabled="saving || !currentPassword || !newPassword">
          {{ saving ? 'Сохранение…' : 'Изменить пароль' }}
        </button>
      </form>
    </section>
  </main>
</template>
