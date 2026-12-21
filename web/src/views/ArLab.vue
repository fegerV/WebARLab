<script setup lang="ts">
import {createEngineSession} from '../modules/ar/engineRegistry'
import type {AREngineSession} from '../modules/ar/engineAdapter'
import type {ArProjectConfig, SmoothingSettings, TrackingResult} from '../modules/ar/types'
import {DEFAULT_SMOOTHING} from '../modules/ar/types'
import {
  DiagnosticsCollector,
  detectBrowser,
  detectCapabilities,
  type DiagnosticsSnapshot,
  type MotionMode,
} from '../modules/diagnostics/metrics'
import {download, toCsv, toJson, toTrialsCsv, toTrialsJson} from '../modules/diagnostics/exporter'
import {
  createTrial,
  EMPTY_CONDITIONS,
  formatMetric,
  loadTrials,
  saveTrials,
  summarizeTrials,
  TEST_PROFILES,
  type TrialConditions,
  type TrialProfile,
  type TrialRecord,
} from '../modules/diagnostics/trials'
import {api, formatMs, type ApiError, type EngineInfo} from '../api/client'
import {computed, onBeforeUnmount, onMounted, reactive, ref} from 'vue'
import {useRoute} from 'vue-router'

const route = useRoute()
const code = ref(String(route.query.code || ''))
const engineId = ref(String(route.query.engine || '8thwall-oss'))

const engines = ref<EngineInfo[]>([])
const enginesError = ref('')
const config = ref<ArProjectConfig | null>(null)
const loadError = ref('')
const loadingConfig = ref(false)
const starting = ref(false)
const running = ref(false)
const paused = ref(false)
const errorText = ref('')
const tick = ref(0)

const motionMode = ref<MotionMode>('static')
const smoothing = reactive<SmoothingSettings>({...DEFAULT_SMOOTHING})
const conditions = reactive<TrialConditions>({...EMPTY_CONDITIONS})
const activeProfile = ref('')
const trials = ref<TrialRecord[]>([])

let session: AREngineSession | null = null
let tickTimer: number | undefined

const collector = new DiagnosticsCollector()

const activeEngine = computed(() => engines.value.find((engine) => engine.id === engineId.value) || null)

const snapshot = computed<DiagnosticsSnapshot>(() => {
  // Reactive dependency so the live metrics refresh while a session is active.
  void tick.value
  return collector.snapshot()
})

const unavailableEntries = computed(() => Object.values(snapshot.value.unavailable))
const comparison = computed(() => summarizeTrials(trials.value))

const canSave = computed(
  () => Boolean(snapshot.value.engine.id) && snapshot.value.durationMs > 0 && !running.value
)

function startTicker() {
  stopTicker()
  tickTimer = window.setInterval(() => {
    tick.value++
  }, 250)
}

function stopTicker() {
  if (tickTimer !== undefined) {
    window.clearInterval(tickTimer)
    tickTimer = undefined
  }
}

async function loadEngines() {
  try {
    const data = await api.engines()
    engines.value = data.engines
    enginesError.value = ''
    if (!data.engines.some((engine) => engine.id === engineId.value)) {
      const fallback = data.engines.find((engine) => engine.status !== 'unavailable')
      if (fallback) engineId.value = fallback.id
    }
  } catch (exception) {
    enginesError.value = exception instanceof Error ? exception.message : 'Не удалось получить список движков'
  }
}

async function loadConfig() {
  const value = code.value.trim()
  if (!value) {
    loadError.value = 'Укажите код AR-проекта'
    config.value = null
    return
  }
  loadingConfig.value = true
  loadError.value = ''
  try {
    config.value = await api.arConfig(value, engineId.value)
  } catch (exception) {
    const err = exception as ApiError
    config.value = null
    loadError.value = String(err?.message || err)
  } finally {
    loadingConfig.value = false
  }
}

async function selectEngine(id: string) {
  if (id === engineId.value) return
  if (running.value || session) stopSession()
  engineId.value = id
  await loadConfig()
}

function stopSession() {
  try {
    session?.stop()
  } catch {
    // Ignore stop errors during cleanup.
  }
  session = null
  running.value = false
  paused.value = false
  stopTicker()
}

async function start() {
  if (!config.value || starting.value) return
  if (session) stopSession()
  starting.value = true
  errorText.value = ''
  const cfg = config.value
  collector.start()
  collector.setEngine({
    id: cfg.engine.id,
    name: cfg.engine.name,
    version: cfg.engine.version,
    status: cfg.engine.status,
    trackingMode: cfg.engine.trackingMode,
    license: cfg.engine.license,
  })
  collector.setCameraStatus('requesting')
  collector.setMotionMode(motionMode.value)
  conditions.projectCode = cfg.project.code

  try {
    const handle = await createEngineSession(cfg.engine.id, {
      engine: cfg.engine,
      target: {
        jsonUrl: cfg.target.jsonUrl,
        url: cfg.target.url,
        imageUrl: cfg.target.imageUrl,
        name: cfg.target.name,
        format: cfg.target.format,
        width: cfg.target.width,
        height: cfg.target.height,
      },
      video: null,
      smoothing: {...smoothing},
      callbacks: {
        onCameraStatus: (status) => {
          collector.setCameraStatus(status)
          if (status === 'failed') {
            errorText.value = errorText.value || 'Камера недоступна'
          }
        },
        onTargetFound: (result: TrackingResult) => {
          collector.markFound()
          collector.recordTarget(result)
        },
        onTargetUpdated: (result: TrackingResult) => collector.recordTarget(result),
        onTargetLost: () => collector.markLost(),
        onFrame: (frame) => collector.setFrame(frame),
        onCorners: (corners) => collector.pushCorners(corners),
        onError: (message) => {
          collector.addError(message)
          errorText.value = message
        },
      },
    })
    session = handle.session
    await handle.session.start()
    collector.markSessionStarted()
    running.value = true
    paused.value = false
    tick.value++
    startTicker()
  } catch (exception) {
    const message = exception instanceof Error ? exception.message : String(exception)
    collector.addError(message)
    if (!errorText.value) errorText.value = message
    stopSession()
    tick.value++
  } finally {
    starting.value = false
  }
}

function togglePause() {
  if (!session || !running.value) return
  if (paused.value) {
    session.resume()
    paused.value = false
  } else {
    session.pause()
    paused.value = true
  }
}

onMounted(async () => {
  trials.value = loadTrials()
  collector.capabilities = await detectCapabilities()
  collector.browser = detectBrowser()
  await loadEngines()
  if (code.value) await loadConfig()
  startTicker()
})

onBeforeUnmount(() => {
  stopSession()
  stopTicker()
})

function exportSnapshotJson() {
  download(`vportal-lab-${snapshot.value.engine.id || 'session'}.json`, toJson(snapshot.value), 'application/json')
}

function exportSnapshotCsv() {
  download(`vportal-lab-${snapshot.value.engine.id || 'session'}.csv`, toCsv(snapshot.value), 'text/csv')
}

function exportTrialsJson() {
  download('vportal-lab-trials.json', toTrialsJson(trials.value), 'application/json')
}

function exportTrialsCsv() {
  download('vportal-lab-trials.csv', toTrialsCsv(trials.value), 'text/csv')
}

function setCutoff(value: string) {
  smoothing.positionCutoff = Number(value) || 1.6
  session?.setSmoothing({...smoothing})
}
function setBeta(value: string) {
  smoothing.positionBeta = Number(value) || 0.05
  session?.setSmoothing({...smoothing})
}
function setRotation(value: string) {
  smoothing.rotationSmoothing = Number(value) || 0.55
  session?.setSmoothing({...smoothing})
}
function setScale(value: string) {
  smoothing.scaleSmoothing = Number(value) || 0.7
  session?.setSmoothing({...smoothing})
}

function setMotionMode(mode: MotionMode) {
  motionMode.value = mode
  collector.setMotionMode(mode)
  tick.value++
}

function applyProfile(profile: TrialProfile) {
  Object.assign(conditions, profile.values)
  activeProfile.value = profile.id
}

function saveRun() {
  if (!canSave.value) return
  const trial = createTrial(
    snapshot.value,
    {...conditions, projectCode: conditions.projectCode || code.value},
    {...smoothing}
  )
  trials.value = [...trials.value, trial]
  saveTrials(trials.value)
}

function removeTrial(id: string) {
  trials.value = trials.value.filter((trial) => trial.id !== id)
  saveTrials(trials.value)
}

function clearTrials() {
  if (!window.confirm('Удалить все сохранённые прогоны из локального списка?')) return
  trials.value = []
  saveTrials(trials.value)
}

function fmt(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'недоступно'
  return Number(value).toFixed(digits)
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleString('ru-RU')
}

function smoothingSummary(trial: TrialRecord) {
  const s = trial.smoothing
  return `${s.positionCutoff}/${s.positionBeta}/${s.rotationSmoothing}/${s.scaleSmoothing}`
}

function recaptureSummary(trial: TrialRecord) {
  const times = trial.snapshot.recaptureTimes
  if (!times.length) return '—'
  return times.map((value) => Math.round(value)).join(', ') + ' мс'
}
</script>

<template>
  <main class="container">
    <h1>Лаборатория AR-тестов</h1>
    <p class="muted">
      Сравнение движков на одном устройстве и одном портрете. Метрики измеряются в браузере;
      показатели, которых движок не отдаёт, помечаются как недоступные и не подменяются оценками.
    </p>

    <div class="panel" style="margin-bottom: 16px">
      <h2>Проект и движок</h2>
      <div class="row">
        <input v-model="code" type="text" placeholder="Код AR-проекта" style="max-width: 260px" @keyup.enter="loadConfig" />
        <button class="btn" :disabled="loadingConfig" @click="loadConfig">
          {{ loadingConfig ? 'Загрузка…' : 'Загрузить конфигурацию' }}
        </button>
      </div>

      <p v-if="enginesError" class="alert warn">{{ enginesError }}</p>
      <p v-if="loadError" class="alert warn">{{ loadError }}</p>

      <div v-if="engines.length" class="engine-list">
        <label
          v-for="engine in engines"
          :key="engine.id"
          class="engine-card"
          :class="{selected: engine.id === engineId, disabled: engine.status === 'unavailable'}"
        >
          <input
            type="radio"
            name="lab-engine"
            :value="engine.id"
            :checked="engine.id === engineId"
            :disabled="engine.status === 'unavailable'"
            @change="selectEngine(engine.id)"
          />
          <div class="engine-body">
            <div class="row" style="gap: 8px">
              <strong>{{ engine.name }}</strong>
              <span class="pill" :class="engine.status">{{ engine.status }}</span>
              <span class="tiny muted mono">v{{ engine.version }}</span>
            </div>
            <p class="tiny muted" style="margin: 4px 0">
              Лицензия: {{ engine.license }} · режим: {{ engine.trackingMode }} · цель: {{ engine.targetFormat }} ·
              компиляция: {{ engine.compileMode === 'client' ? 'в браузере администратора' : 'на сервере' }}
            </p>
            <p class="tiny" style="margin: 4px 0">{{ engine.description }}</p>
            <p v-if="engine.statusReason" class="tiny alert warn" style="margin: 4px 0; padding: 6px 8px">
              {{ engine.statusReason }}
            </p>
          </div>
        </label>
      </div>

      <div v-if="config" class="config-summary">
        <p class="small" style="margin: 0">
          <strong>{{ config.project.title }}</strong> · цель: {{ config.target.format || '—' }} ·
          {{ config.target.width || '?' }}×{{ config.target.height || '?' }} ·
          контрольная сумма:
          <span class="mono tiny">{{ config.target.checksum ? config.target.checksum.slice(0, 12) : '—' }}</span>
        </p>
        <p class="tiny muted" style="margin: 4px 0 0">
          Движок по умолчанию проекта: {{ config.project.defaultEngine || '—' }} · выбран сейчас:
          {{ config.engine.name }} {{ config.engine.version }}
        </p>
      </div>

      <div class="row" style="margin-top: 14px">
        <button class="btn-primary" :disabled="starting || !config || running" @click="start">
          {{ starting ? 'Запуск…' : running ? 'Сессия идёт' : 'Запустить прогон' }}
        </button>
        <button v-if="running" class="btn" @click="togglePause">{{ paused ? 'Продолжить' : 'Пауза' }}</button>
        <button v-if="running || session" class="btn" @click="stopSession">Остановить</button>
        <button class="btn" :disabled="!canSave" @click="saveRun">Сохранить прогон</button>
        <span v-if="starting" class="muted small">Запуск камеры и движка…</span>
      </div>
      <p v-if="errorText && (running || snapshot.engine.id)" class="alert" style="margin-top: 10px">{{ errorText }}</p>
      <p v-if="!canSave && snapshot.engine.id && running" class="tiny muted" style="margin-top: 8px">
        Сохранить прогон можно после остановки сессии.
      </p>
    </div>

    <div v-if="snapshot.engine.id" class="stack">
      <section class="panel">
        <h2>Показатели текущей сессии</h2>
        <div class="lab-grid">
          <div class="metric">
            <div class="label">Движок</div>
            <div class="value small-value">{{ snapshot.engine.name }} {{ snapshot.engine.version }}</div>
          </div>
          <div class="metric">
            <div class="label">Статус движка</div>
            <div class="value small-value">{{ snapshot.engine.status }} · {{ snapshot.engine.trackingMode }}</div>
          </div>
          <div class="metric">
            <div class="label">Статус камеры</div>
            <div class="value small-value">{{ snapshot.cameraStatus }}</div>
          </div>
          <div class="metric">
            <div class="label">Подготовка (запуск до готовности)</div>
            <div class="value">{{ formatMs(snapshot.prepMs) }}</div>
          </div>
          <div class="metric">
            <div class="label">Длительность сессии</div>
            <div class="value">{{ formatMs(snapshot.durationMs) }}</div>
          </div>
          <div class="metric">
            <div class="label">Первое распознавание</div>
            <div class="value">{{ formatMs(snapshot.firstRecognitionMs) }}</div>
          </div>
          <div class="metric">
            <div class="label">Последний повторный захват</div>
            <div class="value">{{ formatMs(snapshot.lastRecaptureMs) }}</div>
          </div>
          <div class="metric">
            <div class="label">Повторные захваты</div>
            <div class="value small-value">
              {{ snapshot.recaptureTimes.length ? snapshot.recaptureTimes.map((v) => Math.round(v)).join(', ') + ' мс' : '—' }}
            </div>
          </div>
          <div class="metric">
            <div class="label">Потери цели</div>
            <div class="value">{{ snapshot.lostCount }}</div>
          </div>
          <div class="metric">
            <div class="label">Сессии распознавания</div>
            <div class="value">{{ snapshot.trackSessions }}</div>
          </div>
          <div class="metric">
            <div class="label">FPS отрисовки</div>
            <div class="value">{{ snapshot.fps }}</div>
          </div>
          <div class="metric">
            <div class="label">Промежуток кадра (мс)</div>
            <div class="value">{{ snapshot.frameTimeMs }}</div>
          </div>
          <div class="metric">
            <div class="label">Частота трекера</div>
            <div class="value">{{ snapshot.trackerFps ?? 'недоступно' }}</div>
          </div>
          <div class="metric">
            <div class="label">Задержка обработки кадра</div>
            <div class="value">{{ snapshot.latencyMs !== null ? snapshot.latencyMs + ' мс' : 'недоступно' }}</div>
          </div>
          <div class="metric">
            <div class="label">Разрешение камеры</div>
            <div class="value small-value">
              {{ snapshot.camera.supported ? `${snapshot.camera.width}×${snapshot.camera.height}` : 'недоступно' }}
            </div>
          </div>
          <div class="metric">
            <div class="label">Дрожание углов (px)</div>
            <div class="value">{{ snapshot.jitterPx ?? 'недоступно' }}</div>
          </div>
          <div class="metric">
            <div class="label">Сэмплов дрожания</div>
            <div class="value">{{ snapshot.jitterSamples }}</div>
          </div>
          <div class="metric">
            <div class="label">Режим движения</div>
            <div class="value small-value">{{ snapshot.motionMode === 'static' ? 'статика' : 'движение' }}</div>
          </div>
          <div class="metric">
            <div class="label">Углы цели (4 шт.)</div>
            <div class="value">{{ snapshot.corners ? snapshot.corners.length : 0 }}</div>
          </div>
          <div class="metric">
            <div class="label">3D-поза / гомография</div>
            <div class="value small-value">
              {{ snapshot.pose ? 'поза' : snapshot.homography ? 'гомография' : 'нет данных' }}
            </div>
          </div>
        </div>

        <h2 style="margin-top: 20px">Углы цели (CSS px)</h2>
        <div v-if="snapshot.corners && snapshot.corners.length" class="corner-list">
          <div v-for="(point, index) in snapshot.corners" :key="index" class="corner-item">
            x={{ point.x.toFixed(1) }}, y={{ point.y.toFixed(1) }}
          </div>
        </div>
        <p v-else class="muted small">Углы появятся, когда цель найдена.</p>

        <h2 style="margin-top: 20px">Матрица/поза последнего результата</h2>
        <p v-if="snapshot.homography" class="tiny mono" style="word-break: break-all">
          H = [{{ snapshot.homography.map((v) => v.toFixed(4)).join(', ') }}]
        </p>
        <p v-else-if="snapshot.pose" class="tiny mono" style="word-break: break-all">
          position = {{ JSON.stringify(snapshot.pose.position) }},
          rotation = {{ JSON.stringify(snapshot.pose.rotation) }},
          scale = {{ snapshot.pose.scale }}
        </p>
        <p v-else class="muted small">Результат появится после распознавания.</p>
        <p v-if="snapshot.homography && !snapshot.pose" class="tiny muted">
          3D-поза из 2D-гомографии не вычисляется.
        </p>

        <h2 style="margin-top: 20px">Недоступные показатели</h2>
        <p class="tiny muted">
          Эти показатели не изобретены: движок или браузер не отдают их через доступный API.
        </p>
        <ul class="small muted">
          <li v-for="(line, index) in unavailableEntries" :key="index">{{ line }}</li>
        </ul>

        <h2 style="margin-top: 20px">Ошибки движка и камеры</h2>
        <p v-if="!snapshot.errors.length" class="muted small">Ошибок не зафиксировано.</p>
        <ul v-else class="small">
          <li v-for="(item, index) in snapshot.errors" :key="index">{{ item.message }}</li>
        </ul>

        <h2 style="margin-top: 20px">Экспорт текущей сессии</h2>
        <div class="row">
          <button class="btn" @click="exportSnapshotJson">JSON</button>
          <button class="btn" @click="exportSnapshotCsv">CSV</button>
        </div>
      </section>

      <section class="panel">
        <h2>Режим движения и сглаживание</h2>
        <div class="row" style="margin-bottom: 10px">
          <button class="btn small" :class="{active: motionMode === 'static'}" @click="setMotionMode('static')">
            Статичная камера
          </button>
          <button class="btn small" :class="{active: motionMode === 'moving'}" @click="setMotionMode('moving')">
            Движение камеры
          </button>
        </div>
        <p class="tiny muted">
          В статичном режиме измеряется дрожание углов (стандартное отклонение, CSS px). В режиме движения
          естественное перемещение камеры не считается ошибкой трекинга и дрожание не оценивается.
        </p>
        <p class="tiny muted">
          Настройки применяются к текущей сессии через <span class="mono">setSmoothing()</span> выбранного
          адаптера.
          <template v-if="activeEngine && !activeEngine.capabilities.runtimeSmoothing">
            Движок {{ activeEngine.name }} не имеет собственного API сглаживания; параметры применяются
            фильтром адаптера.
          </template>
          <template v-else-if="activeEngine && activeEngine.id === 'mindar'">
            MindAR: cutoff → filterMinCF, beta → filterBeta (One Euro внутри движка).
          </template>
        </p>
        <div class="slider-row">
          <input type="range" min="0.2" max="4" step="0.1" :value="smoothing.positionCutoff" @input="setCutoff(($event.target as HTMLInputElement).value)" />
          <span class="mono">{{ smoothing.positionCutoff.toFixed(1) }} Гц (cutoff)</span>
        </div>
        <div class="slider-row">
          <input type="range" min="0" max="1" step="0.01" :value="smoothing.positionBeta" @input="setBeta(($event.target as HTMLInputElement).value)" />
          <span class="mono">β={{ smoothing.positionBeta.toFixed(2) }}</span>
        </div>
        <div class="slider-row">
          <input type="range" min="0" max="1" step="0.01" :value="smoothing.rotationSmoothing" @input="setRotation(($event.target as HTMLInputElement).value)" />
          <span class="mono">вращение={{ smoothing.rotationSmoothing.toFixed(2) }}</span>
        </div>
        <div class="slider-row">
          <input type="range" min="0" max="1" step="0.01" :value="smoothing.scaleSmoothing" @input="setScale(($event.target as HTMLInputElement).value)" />
          <span class="mono">масштаб={{ smoothing.scaleSmoothing.toFixed(2) }}</span>
        </div>
      </section>

      <section class="panel">
        <h2>Условия испытания</h2>
        <p class="tiny muted">
          Профили заполняют условия замера. Ориентиры (не гарантии): первое распознавание ≤ 2 с, повторный
          захват ≤ 1 с, отрисовка ≥ 25 FPS, наклон до 45°, частичное перекрытие до 20%, непрерывная работа
          до 10 минут.
        </p>
        <div class="row" style="margin-bottom: 12px">
          <button
            v-for="profile in TEST_PROFILES"
            :key="profile.id"
            class="btn small"
            :class="{active: activeProfile === profile.id}"
            :title="profile.hint"
            @click="applyProfile(profile)"
          >
            {{ profile.label }}
          </button>
        </div>
        <div class="grid" style="grid-template-columns: repeat(auto-fill, minmax(200px, 1fr))">
          <div class="field">
            <label for="lab-image">Тестовое изображение</label>
            <input id="lab-image" v-model="conditions.testImage" placeholder="например: портрет №1" />
          </div>
          <div class="field">
            <label for="lab-print">Размер печати</label>
            <input id="lab-print" v-model="conditions.printSize" placeholder="A4 (210×297 мм)" />
          </div>
          <div class="field">
            <label for="lab-light">Освещение</label>
            <input id="lab-light" v-model="conditions.lighting" placeholder="равномерное искусственное" />
          </div>
          <div class="field">
            <label for="lab-distance">Дистанция</label>
            <input id="lab-distance" v-model="conditions.distance" placeholder="1.5 м" />
          </div>
          <div class="field">
            <label for="lab-tilt">Угол наклона</label>
            <input id="lab-tilt" v-model="conditions.tilt" placeholder="0°" />
          </div>
          <div class="field">
            <label for="lab-occlusion">Перекрытие</label>
            <input id="lab-occlusion" v-model="conditions.occlusion" placeholder="0%" />
          </div>
          <div class="field">
            <label for="lab-source">Источник камеры</label>
            <select id="lab-source" v-model="conditions.cameraSource">
              <option value="physical">Физическое устройство</option>
              <option value="virtual">Виртуальная камера (автотест)</option>
            </select>
          </div>
        </div>
        <p class="tiny muted">
          Прогоны с виртуальной камерой (Chrome fake device) сохраняются отдельно и не выдаются за испытания
          на физических Android/iPhone: в таблице сравнения они идут отдельной группой.
        </p>
      </section>

      <section class="panel">
        <h2>Параметры окружения</h2>
        <table>
          <tbody>
            <tr><td>Браузер</td><td>{{ snapshot.browser.browser }}</td></tr>
            <tr><td>ОС</td><td>{{ snapshot.browser.os }}</td></tr>
            <tr><td>WebView</td><td>{{ snapshot.browser.isWebView ? 'да' : 'нет' }}</td></tr>
            <tr><td>Экран</td><td>{{ snapshot.browser.screen }}</td></tr>
            <tr><td>WebGL</td><td>{{ snapshot.capabilities.webgl ? 'да' : 'нет' }}</td></tr>
            <tr><td>WebGL2</td><td>{{ snapshot.capabilities.webgl2 ? 'да' : 'нет' }}</td></tr>
            <tr><td>WebAssembly</td><td>{{ snapshot.capabilities.webassembly ? 'да' : 'нет' }}</td></tr>
            <tr><td>SIMD</td><td>{{ snapshot.capabilities.simd ? 'да' : 'нет' }}</td></tr>
            <tr><td>WebGPU</td><td>{{ snapshot.capabilities.webgpu ? 'да' : 'нет' }}</td></tr>
            <tr><td>HTTPS/secure context</td><td>{{ snapshot.capabilities.secureContext ? 'да' : 'нет' }}</td></tr>
            <tr><td>getUserMedia</td><td>{{ snapshot.capabilities.mediaDevices ? 'да' : 'нет' }}</td></tr>
            <tr><td>Пользовательский агент</td><td class="tiny mono">{{ snapshot.browser.userAgent }}</td></tr>
          </tbody>
        </table>
      </section>
    </div>

    <section class="panel" style="margin-top: 16px">
      <div class="row" style="margin-bottom: 10px">
        <h2 style="margin: 0">Сравнение сохранённых прогонов</h2>
        <div class="spacer" />
        <button class="btn small" :disabled="!trials.length" @click="exportTrialsJson">JSON</button>
        <button class="btn small" :disabled="!trials.length" @click="exportTrialsCsv">CSV</button>
        <button class="btn small btn-danger" :disabled="!trials.length" @click="clearTrials">Очистить</button>
      </div>
      <p class="tiny muted">
        Медиана и p95 считаются по фактическим наблюдениям; в скобках — число наблюдений. Группы разделены по
        движку, версии и источнику камеры (физическая / виртуальная).
      </p>
      <div v-if="!comparison.length" class="muted small">Пока нет сохранённых прогонов.</div>
      <div v-else class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Движок</th>
              <th>Камера</th>
              <th>Прогонов</th>
              <th>Первое распознавание, мс</th>
              <th>Повторный захват, мс</th>
              <th>FPS отрисовки</th>
              <th>Частота трекера</th>
              <th>Задержка, мс</th>
              <th>Дрожание, px</th>
              <th>Потери (медиана)</th>
              <th>Ошибок</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in comparison" :key="row.engineId + row.engineVersion + row.cameraSource">
              <td>{{ row.engineName }} {{ row.engineVersion }} <span class="tiny muted">({{ row.trackingMode }})</span></td>
              <td>{{ row.cameraSource === 'physical' ? 'физическая' : 'виртуальная' }}</td>
              <td>{{ row.runs }}</td>
              <td>{{ formatMetric(row.firstRecognition) }}</td>
              <td>{{ formatMetric(row.recapture) }}</td>
              <td>{{ formatMetric(row.fps) }}</td>
              <td>{{ formatMetric(row.trackerFps) }}</td>
              <td>{{ formatMetric(row.latencyMs) }}</td>
              <td>{{ formatMetric(row.jitterPx) }}</td>
              <td>{{ formatMetric(row.lostCount) }}</td>
              <td>{{ row.errors }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2 style="margin-top: 20px">Сохранённые прогоны ({{ trials.length }})</h2>
      <div v-if="!trials.length" class="muted small">Сохраните прогон после остановки сессии.</div>
      <div v-else class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Дата</th>
              <th>Движок</th>
              <th>Камера</th>
              <th>Устройство / браузер</th>
              <th>Код</th>
              <th>Изображение</th>
              <th>Печать</th>
              <th>Свет</th>
              <th>Дистанция</th>
              <th>Наклон</th>
              <th>Перекрытие</th>
              <th>Режим</th>
              <th>Сглаживание (cutoff/β/rot/scale)</th>
              <th>Длительность, с</th>
              <th>Подготовка, мс</th>
              <th>Первое распознавание, мс</th>
              <th>Повторные захваты</th>
              <th>Потери</th>
              <th>FPS</th>
              <th>Частота трекера</th>
              <th>Задержка, мс</th>
              <th>Дрожание, px</th>
              <th>Ошибки</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="trial in trials" :key="trial.id">
              <td>{{ fmtDate(trial.createdAt) }}</td>
              <td>{{ trial.engineName }} {{ trial.engineVersion }} <span class="tiny muted">({{ trial.trackingMode }})</span></td>
              <td>{{ trial.cameraSource === 'physical' ? 'физическая' : 'виртуальная' }}</td>
              <td>{{ trial.device.browser }} / {{ trial.device.os }} <span class="tiny muted">{{ trial.device.screen }}</span></td>
              <td class="mono">{{ trial.projectCode || '—' }}</td>
              <td>{{ trial.testImage || '—' }}</td>
              <td>{{ trial.printSize || '—' }}</td>
              <td>{{ trial.lighting || '—' }}</td>
              <td>{{ trial.distance || '—' }}</td>
              <td>{{ trial.tilt || '—' }}</td>
              <td>{{ trial.occlusion || '—' }}</td>
              <td>{{ trial.motionMode === 'static' ? 'статика' : 'движение' }}</td>
              <td class="mono tiny">{{ smoothingSummary(trial) }}</td>
              <td>{{ trial.durationSec }}</td>
              <td>{{ trial.snapshot.prepMs ?? '—' }}</td>
              <td>{{ trial.snapshot.firstRecognitionMs ?? '—' }}</td>
              <td>{{ recaptureSummary(trial) }}</td>
              <td>{{ trial.snapshot.lostCount }}</td>
              <td>{{ trial.snapshot.fps }}</td>
              <td>{{ trial.snapshot.trackerFps ?? 'недоступно' }}</td>
              <td>{{ trial.snapshot.latencyMs ?? 'недоступно' }}</td>
              <td>{{ trial.snapshot.jitterPx ?? 'недоступно' }}</td>
              <td>{{ trial.snapshot.errors.length }}</td>
              <td><button class="small btn-danger" @click="removeTrial(trial.id)">Удалить</button></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </main>
</template>
