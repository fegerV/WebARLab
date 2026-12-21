<script setup lang="ts">
import {computed, onBeforeUnmount, onMounted, ref} from 'vue'
import {useRoute, useRouter} from 'vue-router'
import {
  api,
  formatDate,
  formatDuration,
  type EngineInfo,
  type EngineTarget,
  type Project,
} from '../api/client'

const route = useRoute()
const router = useRouter()
const id = Number(route.params.id)

const project = ref<Project | null>(null)
const engines = ref<EngineInfo[]>([])
const title = ref('')
const description = ref('')
const soundDefault = ref(true)
const centerFallbackDefault = ref(false)
const defaultEngine = ref('8thwall-oss')
const error = ref('')
const saving = ref(false)
const loading = ref(true)
const targetMessage = ref('')
const compilingEngine = ref('')
const mindarProgress = ref<number | null>(null)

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

const targetsByEngine = computed(() => {
  const map = new Map<string, EngineTarget>()
  for (const target of project.value?.targets || []) map.set(target.engineId, target)
  return map
})

const defaultEngineOptions = computed(() =>
  engines.value.filter((engine) => {
    if (engine.status === 'unavailable') return false
    if (engine.id === project.value?.defaultEngine) return true
    return targetsByEngine.value.get(engine.id)?.status === 'ready'
  })
)

function targetFor(engineId: string): EngineTarget | null {
  return targetsByEngine.value.get(engineId) || null
}

function targetStatusLabel(target: EngineTarget | null): string {
  if (!target) return 'не собрана'
  if (target.status === 'ready') return 'готова'
  if (target.status === 'compiling') return 'компиляция…'
  return 'ошибка'
}

function canCompile(engine: EngineInfo): boolean {
  if (!project.value) return false
  if (engine.status === 'unavailable') return false
  if (compilingEngine.value) return false
  const target = targetFor(engine.id)
  if (target?.status === 'compiling') return false
  if (engine.id === '8thwall-oss' && project.value.status === 'compiling') return false
  return true
}

async function load() {
  try {
    const [projectData, engineData] = await Promise.all([api.project(id), api.engines()])
    project.value = projectData.project
    engines.value = engineData.engines
    title.value = projectData.project.title
    description.value = projectData.project.description
    soundDefault.value = projectData.project.soundDefault
    centerFallbackDefault.value = projectData.project.centerFallbackDefault
    defaultEngine.value = projectData.project.defaultEngine || '8thwall-oss'
    error.value = ''
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Не удалось загрузить проект'
  } finally {
    loading.value = false
    schedulePoll()
  }
}

async function refreshProject() {
  try {
    const data = await api.project(id)
    project.value = data.project
  } catch {
    // Keep the last known state; the next poll will retry.
  }
  schedulePoll()
}

function schedulePoll() {
  window.clearTimeout(pollTimer)
  const compiling =
    project.value?.status === 'compiling' ||
    (project.value?.targets || []).some((target) => target.status === 'compiling')
  if (compiling) pollTimer = window.setTimeout(refreshProject, 1500)
}

onMounted(load)
onBeforeUnmount(() => window.clearTimeout(pollTimer))

async function save() {
  saving.value = true
  error.value = ''
  targetMessage.value = ''
  try {
    const data = await api.updateProject(id, {
      title: title.value,
      description: description.value,
      soundDefault: soundDefault.value,
      centerFallbackDefault: centerFallbackDefault.value,
      defaultEngine: defaultEngine.value,
    })
    project.value = data.project
    targetMessage.value = 'Настройки сохранены'
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Ошибка сохранения'
  } finally {
    saving.value = false
  }
}

async function recompile() {
  error.value = ''
  targetMessage.value = ''
  try {
    const data = await api.recompile(id)
    project.value = data.project
    targetMessage.value = 'Пересборка Image Target 8th Wall запущена'
    schedulePoll()
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Ошибка запуска обработки'
  }
}

async function compileTarget(engine: EngineInfo) {
  if (!project.value) return
  error.value = ''
  targetMessage.value = ''
  if (engine.compileMode === 'client') {
    await compileMind(engine)
    return
  }
  try {
    const data = await api.compileTarget(id, engine.id)
    project.value = data.project
    targetMessage.value = `Компиляция цели «${engine.name}» запущена`
    schedulePoll()
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Ошибка запуска компиляции'
  }
}

async function compileAll() {
  if (!project.value) return
  error.value = ''
  targetMessage.value = ''
  try {
    const data = await api.compileAll(id)
    project.value = data.project
    const queued = data.queued.length ? data.queued.join(', ') : '—'
    const skipped = data.skipped.length
      ? data.skipped.map((item) => `${item.engineId} (${item.reason || 'пропущен'})`).join('; ')
      : '—'
    targetMessage.value = `Запущено: ${queued}. Пропущено: ${skipped}`
    schedulePoll()
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Ошибка запуска сборки всех целей'
  }
}

const scriptPromises = new Map<string, Promise<void>>()

function loadScript(url: string): Promise<void> {
  const cached = scriptPromises.get(url)
  if (cached) return cached
  const promise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[data-vportal-admin-src="${url}"]`)
    if (existing) {
      resolve()
      return
    }
    const script = document.createElement('script')
    script.src = url
    script.async = true
    script.dataset.vportalAdminSrc = url
    script.addEventListener('load', () => resolve())
    script.addEventListener('error', () => {
      script.remove()
      scriptPromises.delete(url)
      reject(new Error('Не удалось загрузить локальный компилятор MindAR'))
    })
    document.head.appendChild(script)
  })
  scriptPromises.set(url, promise)
  return promise
}

/**
 * MindAR .mind targets are compiled locally in the administrator's browser by
 * the MindAR compiler bundled in /external/mindar/mindar-image.prod.js.
 * Nothing is uploaded to external services: the resulting .mind is sent only
 * to this server.
 */
async function compileMind(engine: EngineInfo) {
  if (!project.value) return
  compilingEngine.value = engine.id
  mindarProgress.value = 0
  try {
    const compilerUrl = engine.compilerUrl || '/external/mindar/mindar-image.prod.js'
    const previousThree = (window as any).MINDAR?.IMAGE?.MindARThree
    await loadScript(compilerUrl)
    const imageNamespace = (window as any).MINDAR?.IMAGE
    if (previousThree && imageNamespace && !imageNamespace.MindARThree) {
      imageNamespace.MindARThree = previousThree
    }
    const Compiler = imageNamespace?.Compiler || (window as any).MINDAR?.Compiler
    if (typeof Compiler !== 'function') {
      throw new Error('В загруженном скрипте не найден компилятор MindAR')
    }

    const image = new Image()
    image.decoding = 'async'
    image.src = `/api/projects/${id}/image?t=${Date.now()}`
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('Не удалось загрузить изображение проекта'))
    })

    const maxSide = 1024
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight))
    const width = Math.max(1, Math.round(image.naturalWidth * scale))
    const height = Math.max(1, Math.round(image.naturalHeight * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D недоступен в браузере')
    ctx.drawImage(image, 0, 0, width, height)

    const compiler = new Compiler()
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const finish = (reason?: unknown) => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        if (reason) reject(reason instanceof Error ? reason : new Error(String(reason)))
        else resolve()
      }
      const timer = window.setTimeout(
        () => finish(new Error('Компилятор MindAR не завершил работу за 180 секунд')),
        180000
      )
      try {
        const result = compiler.compileImageTargets([canvas], (percent: number) => {
          mindarProgress.value = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)))
        })
        Promise.resolve(result).then(() => finish()).catch((reason: unknown) => finish(reason))
      } catch (reason) {
        finish(reason)
      }
    })

    const exported = compiler.exportData()
    let buffer: ArrayBuffer
    if (exported instanceof ArrayBuffer) {
      buffer = exported
    } else if (ArrayBuffer.isView(exported)) {
      buffer = exported.buffer.slice(exported.byteOffset, exported.byteOffset + exported.byteLength) as ArrayBuffer
    } else {
      throw new Error('Компилятор MindAR вернул данные неизвестного формата')
    }
    if (!buffer || buffer.byteLength < 512) {
      throw new Error('Компилятор MindAR вернул пустой файл .mind')
    }

    const data = await api.uploadMind(id, buffer, width, height)
    project.value = data.project
    targetMessage.value = `Цель MindAR собрана локально в браузере (${(buffer.byteLength / 1024).toFixed(1)} КБ) и загружена на сервер`
  } catch (exception) {
    error.value = exception instanceof Error ? exception.message : 'Ошибка компиляции MindAR'
  } finally {
    compilingEngine.value = ''
    mindarProgress.value = null
    schedulePoll()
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

function arLink(engineId: string) {
  return `/ar/${project.value?.code}?engine=${encodeURIComponent(engineId)}`
}

function labLink(engineId: string) {
  return `/lab?code=${encodeURIComponent(project.value?.code || '')}&engine=${encodeURIComponent(engineId)}`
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
    <div v-if="targetMessage" class="alert warn" style="margin-bottom: 14px">{{ targetMessage }}</div>
    <p v-if="loading" class="muted">Загрузка…</p>

    <template v-if="project">
      <h1>{{ project.title }}</h1>
      <p class="small muted" style="margin-bottom: 16px">
        Код: <span class="mono">{{ project.code }}</span> · Создан: {{ formatDate(project.createdAt) }} ·
        Обновлён: {{ formatDate(project.updatedAt) }} · {{ project.views }} просмотров ·
        Движок по умолчанию: <span class="mono">{{ project.defaultEngine }}</span>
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
          <div class="field">
            <label for="default-engine">Движок по умолчанию (для QR-кода и /ar/ без параметра engine)</label>
            <select id="default-engine" v-model="defaultEngine">
              <option
                v-for="engine in defaultEngineOptions"
                :key="engine.id"
                :value="engine.id"
              >
                {{ engine.name }} {{ engine.version }} ({{ engine.status }})
              </option>
            </select>
            <p class="tiny muted" style="margin: 6px 0 0">
              Выбрать можно только движок, для которого цель уже собрана и не помечена как недоступная.
            </p>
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

      <section class="panel" style="margin-top: 18px">
        <div class="row" style="margin-bottom: 10px">
          <h2 style="margin: 0">Цели движков (targets)</h2>
          <div class="spacer" />
          <button class="btn small" :disabled="!!compilingEngine" @click="compileAll">Собрать все поддерживаемые</button>
        </div>
        <p class="tiny muted">
          Один проект — одно исходное изображение и одно видео, но независимые артефакты трекинга для
          каждого движка. Форматы не смешиваются; у каждого артефакта свой статус, версия, контрольная сумма и
          ошибка компиляции.
        </p>

        <div class="table-scroll">
          <table class="data-table targets-table">
            <thead>
              <tr>
                <th>Движок</th>
                <th>Статус</th>
                <th>Версия движка / компилятора</th>
                <th>Формат</th>
                <th>Контрольная сумма</th>
                <th>Создана / обновлена</th>
                <th>Действия</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="engine in engines" :key="engine.id">
                <td>
                  <strong>{{ engine.name }}</strong>
                  <div class="tiny muted">
                    id: <span class="mono">{{ engine.id }}</span> · {{ engine.trackingMode }} ·
                    {{ engine.license }}
                  </div>
                  <div class="tiny muted">цель: {{ engine.targetFormat }}</div>
                </td>
                <td>
                  <span
                    class="pill"
                    :class="engine.status === 'unavailable' ? 'error' : targetFor(engine.id)?.status || 'draft'"
                  >
                    {{ engine.status === 'unavailable' ? 'движок недоступен' : targetStatusLabel(targetFor(engine.id)) }}
                  </span>
                  <div v-if="engine.status === 'unavailable'" class="tiny muted" style="margin-top: 4px">
                    {{ engine.statusReason }}
                  </div>
                  <div v-if="compilingEngine === engine.id && mindarProgress !== null" class="tiny muted" style="margin-top: 4px">
                    Компиляция .mind: {{ mindarProgress }}%
                    <div class="progress" style="margin-top: 4px">
                      <div :style="{width: mindarProgress + '%'}" />
                    </div>
                  </div>
                </td>
                <td class="tiny">
                  <template v-if="targetFor(engine.id)">
                    движок {{ targetFor(engine.id)?.engineVersion || '—' }}<br />
                    компилятор {{ targetFor(engine.id)?.compilerVersion || '—' }}
                  </template>
                  <template v-else>
                    движок {{ engine.version }}<br />
                    компилятор {{ engine.compilerVersion }}
                  </template>
                  <div
                    v-if="targetFor(engine.id)?.meta && (targetFor(engine.id)?.meta as Record<string, unknown>)?.keypoints"
                    class="muted"
                  >
                    ключевых точек: {{ (targetFor(engine.id)?.meta as Record<string, unknown>).keypoints }}
                  </div>
                </td>
                <td class="tiny mono">{{ targetFor(engine.id)?.format || engine.targetFormat }}</td>
                <td class="tiny mono" style="word-break: break-all">
                  {{ targetFor(engine.id)?.checksum ? targetFor(engine.id)?.checksum?.slice(0, 16) + '…' : '—' }}
                </td>
                <td class="tiny">
                  <template v-if="targetFor(engine.id)">
                    {{ formatDate(targetFor(engine.id)!.createdAt) }}<br />
                    {{ formatDate(targetFor(engine.id)!.updatedAt) }}
                  </template>
                  <template v-else>—</template>
                </td>
                <td>
                  <div class="row" style="gap: 6px; flex-wrap: wrap">
                    <button
                      class="small"
                      :disabled="!canCompile(engine)"
                      @click="compileTarget(engine)"
                    >
                      {{
                        compilingEngine === engine.id
                          ? 'Компиляция…'
                          : engine.compileMode === 'client'
                            ? (targetFor(engine.id)?.status === 'ready' ? 'Пересобрать .mind' : 'Собрать .mind')
                            : (targetFor(engine.id)?.status === 'ready' ? 'Пересобрать' : 'Собрать')
                      }}
                    </button>
                    <template v-if="project.status === 'ready' && targetFor(engine.id)?.status === 'ready' && engine.status !== 'unavailable'">
                      <a class="btn small btn-primary" :href="arLink(engine.id)" target="_blank">Открыть AR</a>
                      <RouterLink class="btn small" :to="labLink(engine.id)">Лаборатория</RouterLink>
                      <a
                        v-if="targetFor(engine.id)?.fileUrl"
                        class="btn small"
                        :href="targetFor(engine.id)!.fileUrl!"
                        target="_blank"
                      >
                        Цель (preview)
                      </a>
                    </template>
                  </div>
                  <div
                    v-if="targetFor(engine.id)?.error"
                    class="alert tiny"
                    style="margin-top: 8px; padding: 6px 8px; white-space: pre-wrap"
                  >
                    {{ targetFor(engine.id)?.error }}
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="tiny muted" style="margin-top: 10px">
          Для MindAR файл <span class="mono">.mind</span> компилируется локальным компилятором MindAR прямо в
          браузере администратора и загружается только на этот сервер. Для экспериментального трекера
          opencv-wasm цель — JSON с ключевыми точками и дескрипторами (FAST/BRIEF).
        </p>
      </section>
    </template>
  </main>
</template>
