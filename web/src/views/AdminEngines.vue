<script setup lang="ts">
import {onMounted, ref} from 'vue'
import {api, type EngineInfo} from '../api/client'

const engines = ref<EngineInfo[]>([])
const loading = ref(true)
const error = ref('')

const capabilityLabels: Record<string, string> = {
  imageTargets: 'Image Targets',
  slam: 'SLAM',
  face: 'Face',
  sky: 'Sky',
  keyRequired: 'Нужен API-ключ',
  cloudRequired: 'Нужно облако',
  runtimeSmoothing: 'Сглаживание во время сессии',
  targetQualityApi: 'API оценки качества цели',
  cameraInfo: 'Разрешение камеры',
  frameLatency: 'Задержка обработки кадра',
}

async function load() {
  loading.value = true
  try {
    const data = await api.engines()
    engines.value = data.engines
    error.value = ''
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Не удалось загрузить движки'
  } finally {
    loading.value = false
  }
}

onMounted(load)

function statusLabel(status: EngineInfo['status']) {
  if (status === 'ready') return 'готов'
  if (status === 'experimental') return 'экспериментальный'
  return 'недоступен'
}
</script>

<template>
  <main class="container">
    <div class="row" style="margin-bottom: 16px">
      <h1 style="margin: 0">AR-движки</h1>
      <div class="spacer" />
      <button class="btn small" :disabled="loading" @click="load">Обновить статусы</button>
    </div>

    <div v-if="error" class="alert" style="margin-bottom: 14px">{{ error }}</div>
    <p v-if="loading" class="muted">Загрузка…</p>

    <div v-else class="engine-list">
      <article v-for="engine in engines" :key="engine.id" class="engine-card static">
        <div class="engine-body">
          <div class="row" style="gap: 8px; flex-wrap: wrap">
            <strong>{{ engine.name }}</strong>
            <span class="pill" :class="engine.status">{{ statusLabel(engine.status) }}</span>
            <span class="tiny muted mono">id: {{ engine.id }} · v{{ engine.version }}</span>
          </div>
          <p class="tiny muted" style="margin: 6px 0">
            Лицензия: {{ engine.license }} · режим трекинга: {{ engine.trackingMode }} ·
            формат цели: {{ engine.targetFormat }} ·
            компиляция цели: {{ engine.compileMode === 'client' ? 'в браузере администратора' : 'на сервере' }}
          </p>
          <p class="small" style="margin: 6px 0">{{ engine.description }}</p>
          <p v-if="engine.statusReason" class="alert warn small" style="margin: 8px 0; padding: 8px 10px">
            <strong>Причина статуса:</strong> {{ engine.statusReason }}
          </p>
          <div v-if="engine.compileMode === 'client'" class="tiny muted" style="margin: 6px 0">
            Локальный компилятор:
            <span class="mono">{{ engine.compilerUrl || '—' }}</span>
            · runtime:
            <span class="mono">{{ engine.scriptUrl || '—' }}</span>
          </div>
          <p class="tiny muted" style="margin: 6px 0">
            Статус вычисляется по наличию локальных файлов runtime в web/dist. Внешние CDN не используются.
          </p>

          <table class="data-table" style="margin-top: 10px">
            <thead>
              <tr><th>Возможность</th><th>Поддержка</th></tr>
            </thead>
            <tbody>
              <tr v-for="(label, key) in capabilityLabels" :key="key">
                <td>{{ label }}</td>
                <td>{{ (engine.capabilities as unknown as Record<string, boolean>)[key] ? 'да' : 'нет' }}</td>
              </tr>
            </tbody>
          </table>

          <div class="row" style="margin-top: 12px">
            <RouterLink class="btn small" :to="`/lab?engine=${engine.id}`">Открыть в лаборатории</RouterLink>
          </div>
        </div>
      </article>
    </div>
  </main>
</template>
