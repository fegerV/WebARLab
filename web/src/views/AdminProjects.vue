<script setup lang="ts">
import {computed, onBeforeUnmount, onMounted, ref} from 'vue'
import {useRouter} from 'vue-router'
import {api, formatDate, formatDuration, type Project} from '../api/client'

const router = useRouter()
const projects = ref<Project[]>([])
const loading = ref(true)
const error = ref('')

const showForm = ref(false)
const title = ref('')
const description = ref('')
const soundDefault = ref(true)
const centerFallbackDefault = ref(false)
const imageFile = ref<File | null>(null)
const videoFile = ref<File | null>(null)
const imagePreview = ref('')
const videoPreview = ref('')
const uploadPercent = ref(0)
const uploading = ref(false)

const qrProject = ref<Project | null>(null)

let pollTimer: number | undefined

const compiling = computed(
  () =>
    projects.value.some((p) => p.status === 'compiling') ||
    projects.value.some((p) => (p.targets || []).some((target) => target.status === 'compiling'))
)

async function load() {
  try {
    const data = await api.projects()
    projects.value = data.projects
    error.value = ''
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Не удалось загрузить проекты'
  } finally {
    loading.value = false
    schedulePoll()
  }
}

function schedulePoll() {
  window.clearTimeout(pollTimer)
  if (compiling.value) pollTimer = window.setTimeout(load, 1500)
}

onMounted(load)
onBeforeUnmount(() => window.clearTimeout(pollTimer))

function setImage(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0] || null
  imageFile.value = file
  if (imagePreview.value) URL.revokeObjectURL(imagePreview.value)
  imagePreview.value = file ? URL.createObjectURL(file) : ''
}

function setVideo(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0] || null
  videoFile.value = file
  if (videoPreview.value) URL.revokeObjectURL(videoPreview.value)
  videoPreview.value = file ? URL.createObjectURL(file) : ''
}

function resetForm() {
  title.value = ''
  description.value = ''
  imageFile.value = null
  videoFile.value = null
  imagePreview.value = ''
  videoPreview.value = ''
  soundDefault.value = true
  centerFallbackDefault.value = false
  uploadPercent.value = 0
  showForm.value = false
}

function upload(): Promise<Project> {
  const form = new FormData()
  form.append('title', title.value)
  form.append('description', description.value)
  form.append('soundDefault', String(soundDefault.value))
  form.append('centerFallbackDefault', String(centerFallbackDefault.value))
  if (imageFile.value) form.append('image', imageFile.value)
  if (videoFile.value) form.append('video', videoFile.value)

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/projects')
    xhr.withCredentials = true
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) uploadPercent.value = Math.round((event.loaded / event.total) * 100)
    }
    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText)
        if (xhr.status >= 200 && xhr.status < 300) resolve(data.project as Project)
        else reject(new Error(data?.message || `Ошибка ${xhr.status}`))
      } catch {
        reject(new Error('Некорректный ответ сервера'))
      }
    }
    xhr.onerror = () => reject(new Error('Сеть недоступна'))
    xhr.send(form)
  })
}

async function submit() {
  if (!imageFile.value || !videoFile.value) {
    error.value = 'Добавьте фотографию и видео'
    return
  }
  uploading.value = true
  error.value = ''
  try {
    const project = await upload()
    projects.value = [project, ...projects.value]
    resetForm()
    schedulePoll()
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Ошибка загрузки'
  } finally {
    uploading.value = false
  }
}

async function remove(project: Project) {
  if (!window.confirm(`Удалить проект «${project.title}»? Действие необратимо.`)) return
  try {
    await api.deleteProject(project.id)
    projects.value = projects.value.filter((item) => item.id !== project.id)
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Ошибка удаления'
  }
}

async function recompile(project: Project) {
  try {
    const data = await api.recompile(project.id)
    projects.value = projects.value.map((item) => (item.id === project.id ? data.project : item))
    schedulePoll()
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Ошибка запуска обработки'
  }
}

function statusLabel(project: Project) {
  if (project.status === 'ready') return 'Готов'
  if (project.status === 'compiling') return project.stage || 'Обработка'
  if (project.status === 'error') return 'Ошибка'
  return 'Черновик'
}
</script>

<template>
  <main class="container">
    <div class="row" style="margin-bottom: 16px">
      <h1 style="margin: 0">AR-проекты</h1>
      <div class="spacer" />
      <button class="btn-primary" @click="showForm = !showForm">
        {{ showForm ? 'Свернуть' : 'Новый проект' }}
      </button>
    </div>

    <div v-if="error" class="alert" style="margin-bottom: 14px">{{ error }}</div>

    <section v-if="showForm" class="panel" style="margin-bottom: 18px">
      <h2>Новый AR-проект</h2>
      <div class="field">
        <label for="title">Название</label>
        <input id="title" v-model="title" placeholder="Например: Портрет в фойе" />
      </div>
      <div class="field">
        <label for="description">Описание (необязательно)</label>
        <textarea id="description" v-model="description" rows="2" />
      </div>
      <div class="grid" style="grid-template-columns: repeat(auto-fill, minmax(240px, 1fr))">
        <div class="field">
          <label for="image">Фотография (JPG, PNG, WebP)</label>
          <input id="image" type="file" accept="image/jpeg,image/png,image/webp" @change="setImage" />
          <p class="tiny muted" style="margin: 6px 0 0">
            Вертикальные и горизонтальные фото. Минимум 480×640.
          </p>
        </div>
        <div class="field">
          <label for="video">Видео (MP4 или MOV)</label>
          <input id="video" type="file" accept="video/mp4,video/quicktime,.mp4,.mov" @change="setVideo" />
          <p class="tiny muted" style="margin: 6px 0 0">
            Видео ляжет на фото целиком и сохранит его пропорции.
          </p>
        </div>
      </div>

      <div v-if="imagePreview || videoPreview" class="thumbs" style="margin-bottom: 14px">
        <img v-if="imagePreview" :src="imagePreview" alt="Предпросмотр фото" />
        <video v-if="videoPreview" :src="videoPreview" controls muted playsinline />
      </div>

      <div class="row" style="margin-bottom: 14px">
        <label class="row small" style="margin: 0; color: var(--text)">
          <input v-model="soundDefault" type="checkbox" style="width: auto" /> Звук включён по умолчанию
        </label>
        <label class="row small" style="margin: 0; color: var(--text)">
          <input v-model="centerFallbackDefault" type="checkbox" style="width: auto" />
          Экспериментальный режим: видео по центру при потере портрета
        </label>
      </div>

      <div v-if="uploading" class="progress" style="margin-bottom: 10px">
        <div :style="{width: uploadPercent + '%'}" />
      </div>

      <div class="row">
        <button class="btn-primary" :disabled="uploading" @click="submit">
          {{ uploading ? `Загрузка ${uploadPercent}%` : 'Создать и обработать' }}
        </button>
        <button class="btn-ghost" :disabled="uploading" @click="resetForm">Отмена</button>
      </div>
    </section>

    <p v-if="loading" class="muted">Загрузка…</p>
    <p v-else-if="!projects.length" class="muted">
      Пока нет проектов. Создайте первый: загрузите фотографию и видео.
    </p>

    <div v-else class="grid">
      <article v-for="project in projects" :key="project.id" class="panel">
        <div class="thumbs" style="margin-bottom: 12px">
          <img v-if="project.image" :src="project.image.url" :alt="project.title" loading="lazy" />
          <div style="flex: 1; min-width: 0">
            <div class="row" style="gap: 8px; margin-bottom: 4px">
              <strong style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                {{ project.title }}
              </strong>
            </div>
            <span class="pill" :class="project.status">{{ statusLabel(project) }}</span>
            <div v-if="project.targets?.length" class="row" style="gap: 6px; margin-top: 6px; flex-wrap: wrap">
              <span
                v-for="target in project.targets"
                :key="target.engineId"
                class="pill"
                :class="target.status"
                :title="target.error || target.format || ''"
              >
                {{ target.engineName }}:
                {{ target.status === 'ready' ? 'готова' : target.status === 'compiling' ? 'сборка…' : 'ошибка' }}
              </span>
            </div>
            <p class="tiny muted" style="margin: 6px 0 0">
              Движок по умолчанию: <span class="mono">{{ project.defaultEngine }}</span>
            </p>
            <p class="tiny muted" style="margin: 8px 0 0">
              <template v-if="project.status === 'compiling'">{{ project.progress }}% · {{ project.stage }}</template>
              <template v-else-if="project.status === 'error'">{{ project.error }}</template>
              <template v-else>
                {{ formatDuration(project.video?.duration ?? null) }} · {{ project.views }} просмотров
              </template>
            </p>
            <p v-if="project.status === 'ready' && project.video?.warning" class="tiny" style="margin: 6px 0 0; color: var(--accent)">
              {{ project.video.warning }}
            </p>
            <div v-if="project.status === 'compiling'" class="progress" style="margin-top: 8px">
              <div :style="{width: project.progress + '%'}" />
            </div>
          </div>
        </div>

        <p class="tiny muted" style="margin-bottom: 4px">Код: <span class="mono">{{ project.code }}</span></p>
        <p class="tiny muted" style="margin-bottom: 12px">Создан: {{ formatDate(project.createdAt) }}</p>

        <div class="row" style="gap: 8px">
          <a v-if="project.status === 'ready'" class="btn btn-primary small" :href="`/ar/${project.code}`" target="_blank">
            Открыть AR
          </a>
          <button class="small" :disabled="project.status === 'compiling'" @click="qrProject = project">QR-код</button>
          <button class="small" @click="router.push(`/admin/projects/${project.id}`)">Изменить</button>
          <button class="small" :disabled="project.status === 'compiling'" @click="recompile(project)">Пересобрать</button>
          <button class="small btn-danger" @click="remove(project)">Удалить</button>
        </div>
      </article>
    </div>

    <div v-if="qrProject" class="modal-backdrop" @click.self="qrProject = null">
      <div class="modal">
        <h2>QR-код проекта</h2>
        <p class="small muted">{{ qrProject.title }}</p>
        <div class="qr-frame" style="margin-bottom: 14px">
          <img :src="`/api/projects/${qrProject.id}/qr.png?size=512&t=${qrProject.updatedAt}`" alt="QR-код" />
        </div>
        <p class="tiny muted mono" style="word-break: break-all">{{ qrProject.arUrl }}</p>
        <div class="row" style="margin-top: 12px">
          <a class="btn btn-primary" :href="`/api/projects/${qrProject.id}/qr.png?size=1024`" download>
            Скачать PNG
          </a>
          <a class="btn" :href="`/api/projects/${qrProject.id}/qr.svg`" download>SVG</a>
          <div class="spacer" />
          <button class="btn-ghost" @click="qrProject = null">Закрыть</button>
        </div>
      </div>
    </div>
  </main>
</template>
