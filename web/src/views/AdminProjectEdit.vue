<script setup lang="ts">
import {computed, onBeforeUnmount, onMounted, ref} from 'vue'
import {useRoute, useRouter} from 'vue-router'
import {api, formatDate, formatDuration, type Project} from '../api/client'

const route = useRoute()
const router = useRouter()
const id = Number(route.params.id)

const project = ref<Project | null>(null)
const title = ref('')
const description = ref('')
const soundDefault = ref(true)
const centerFallbackDefault = ref(false)
const error = ref('')
const saving = ref(false)
const loading = ref(true)

let pollTimer: number | undefined

const qualityParts = computed(() => {
  const parts = project.value?.quality?.parts
  if (!parts) return []
  const labels: Record<string, string> = {
    detail: 'Детализация',
    contrast: 'Контраст',
    spread: 'Равномерность деталей',
    coverage: 'Покрытие кадра',
    resolution: 'Разрешение',
  }
  return Object.entries(parts).map(([key, value]) => ({key, label: labels[key] || key, value}))
})

const scoreClass = computed(() => {
  const score = project.value?.quality?.score ?? 0
  if (score >= 70) return 'good'
  if (score >= 45) return 'mid'
  return 'bad'
})

async function load() {
  try {
    const data = await api.project(id)
    project.value = data.project
    title.value = data.project.title
    description.value = data.project.description
    soundDefault.value = data.project.soundDefault
    centerFallbackDefault.value = data.project.centerFallbackDefault
    error.value = ''
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Не удалось загрузить проект'
  } finally {
    loading.value = false
    schedulePoll()
  }
}

function schedulePoll() {
  window.clearTimeout(pollTimer)
  if (project.value?.status === 'compiling') pollTimer = window.setTimeout(load, 1500)
}

onMounted(load)
onBeforeUnmount(() => window.clearTimeout(pollTimer))

async function save() {
  saving.value = true
  error.value = ''
  try {
    const data = await api.updateProject(id, {
      title: title.value,
      description: description.value,
      soundDefault: soundDefault.value,
      centerFallbackDefault: centerFallbackDefault.value,
    })
    project.value = data.project
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Ошибка сохранения'
  } finally {
    saving.value = false
  }
}

async function recompile() {
  try {
    const data = await api.recompile(id)
    project.value = data.project
    schedulePoll()
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Ошибка запуска обработки'
  }
}

async function remove() {
  if (!window.confirm('Удалить проект вместе с файлами? Действие необратимо.')) return
  try {
    await api.deleteProject(id)
    router.push('/admin')
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Ошибка удаления'
  }
}
</script>

<template>
  <main class="container">
    <div class="row" style="margin-bottom: 14px">
      <RouterLink to="/admin" class="small">← К списку</RouterLink>
      <div class="spacer" />
      <a v-if="project?.status === 'ready'" class="btn small" :href="project.labUrl" target="_blank">
        Открыть в лаборатории
      </a>
      <a v-if="project?.status === 'ready'" class="btn btn-primary small" :href="`/ar/${project.code}`" target="_blank">
        Открыть AR
      </a>
    </div>

    <div v-if="error" class="alert" style="margin-bottom: 14px">{{ error }}</div>
    <p v-if="loading" class="muted">Загрузка…</p>

    <template v-if="project">
      <h1>{{ project.title }}</h1>
      <p class="small muted" style="margin-bottom: 16px">
        Код: <span class="mono">{{ project.code }}</span> · Создан: {{ formatDate(project.createdAt) }} ·
        Обновлён: {{ formatDate(project.updatedAt) }} · {{ project.views }} просмотров
      </p>

      <div class="grid" style="grid-template-columns: repeat(auto-fill, minmax(320px, 1fr))">
        <section class="panel">
          <h2>Предпросмотр</h2>
          <div class="row" style="align-items: flex-start">
            <img
              v-if="project.image"
              :src="project.image.url"
              alt="Фотография"
              style="width: 140px; border-radius: 8px; border: 1px solid var(--border)"
            />
            <video
              v-if="project.video"
              :src="project.video.url"
              controls
              muted
              playsinline
              style="width: 180px; border-radius: 8px; border: 1px solid var(--border); background: #000"
            />
          </div>
          <p class="tiny muted" style="margin-top: 10px">
            Фото: {{ project.image?.width }}×{{ project.image?.height }}px ·
            Видео: {{ project.video?.width }}×{{ project.video?.height }}px,
            {{ formatDuration(project.video?.duration ?? null) }}
            <template v-if="project.video?.transcoded"> · перекодировано в H.264</template>
          </p>
          <p v-if="project.video?.warning" class="tiny" style="margin-top: 8px; color: var(--accent)">
            {{ project.video.warning }}
          </p>

          <h2 style="margin-top: 18px">QR-код</h2>
          <div class="qr-frame" style="max-width: 220px">
            <img :src="`/api/projects/${project.id}/qr.png?size=512&t=${project.updatedAt}`" alt="QR-код" />
          </div>
          <div class="row" style="margin-top: 10px">
            <a class="btn small" :href="`/api/projects/${project.id}/qr.png?size=1024`" download>Скачать PNG</a>
            <a class="btn small" :href="`/api/projects/${project.id}/qr.svg`" download>SVG</a>
          </div>
          <p class="tiny mono muted" style="margin-top: 8px; word-break: break-all">{{ project.arUrl }}</p>
        </section>

        <section class="panel">
          <h2>Настройки</h2>
          <div class="field">
            <label for="title">Название</label>
            <input id="title" v-model="title" />
          </div>
          <div class="field">
            <label for="description">Описание</label>
            <textarea id="description" v-model="description" rows="3" />
          </div>
          <div class="field row" style="gap: 8px">
            <label style="margin: 0; color: var(--text)" class="row small">
              <input v-model="soundDefault" type="checkbox" style="width: auto" /> Звук по умолчанию
            </label>
            <label style="margin: 0; color: var(--text)" class="row small">
              <input v-model="centerFallbackDefault" type="checkbox" style="width: auto" />
              Видео по центру при потере
            </label>
          </div>
          <div class="row">
            <button class="btn-primary" :disabled="saving" @click="save">
              {{ saving ? 'Сохранение…' : 'Сохранить' }}
            </button>
            <button :disabled="project.status === 'compiling'" @click="recompile">Пересобрать Image Target</button>
            <button class="btn-danger" @click="remove">Удалить</button>
          </div>

          <div v-if="project.status === 'compiling'" style="margin-top: 16px">
            <p class="small muted">{{ project.stage }} · {{ project.progress }}%</p>
            <div class="progress"><div :style="{width: project.progress + '%'}" /></div>
          </div>

          <div v-if="project.error" class="alert" style="margin-top: 16px">
            <strong>Ошибка обработки</strong>
            <p class="tiny mono" style="margin: 6px 0 0; white-space: pre-wrap">{{ project.error }}</p>
          </div>
        </section>

        <section class="panel">
          <h2>Пригодность изображения</h2>
          <template v-if="project.quality">
            <div class="row" style="align-items: baseline; margin-bottom: 12px">
              <span class="score" :class="scoreClass">{{ project.quality.score }}</span>
              <span class="muted small">из 100</span>
            </div>
            <div v-for="part in qualityParts" :key="part.key" class="meter">
              <div class="meter-head"><span>{{ part.label }}</span><span>{{ part.value }}</span></div>
              <div class="meter-bar"><div :style="{width: part.value + '%'}" /></div>
            </div>
            <ul class="small" style="padding-left: 18px; margin: 12px 0 8px">
              <li v-for="line in project.quality.advice" :key="line">{{ line }}</li>
            </ul>
            <p class="tiny muted">{{ project.quality.note }}</p>
          </template>
          <p v-else class="muted small">Оценка появится после обработки.</p>
        </section>
      </div>
    </template>
  </main>
</template>
