<script setup lang="ts">
import {eighthWallAdapter} from '../modules/ar/engineRegistry'
import type {AREngineAdapter, AREngineSession} from '../modules/ar/engineAdapter'
import type {SmoothingSettings, TrackingResult, DiagnosticsSnapshot} from '../modules/ar/types'
import {DEFAULT_SMOOTHING} from '../modules/ar/types'
import {DiagnosticsCollector, detectBrowser, detectCapabilities} from '../modules/diagnostics/metrics'
import {download, toCsv, toJson} from '../modules/diagnostics/exporter'
import type {ArProjectConfig} from '../modules/ar/types'
import {api, type ApiError} from '../api/client'
import {computed, onBeforeUnmount, onMounted, ref} from 'vue'
import {useRoute} from 'vue-router'

const route = useRoute()
const code = ref(String(route.query.code || ''))

const config = ref<ArProjectConfig | null>(null)
const loadError = ref('')
const running = ref(false)
const started = ref(false)
const errorText = ref('')

const smoothing: SmoothingSettings = {...DEFAULT_SMOOTHING}
let session: AREngineSession | null = null

const collector = new DiagnosticsCollector()

async function start() {
  if (!config.value || running.value) return
  running.value = true
  errorText.value = ''
  collector.start()
  const cfg = config.value
  try {
    const s = eighthWallAdapter.createSession({
      engine: cfg.engine,
      target: {jsonUrl: cfg.target.jsonUrl, imageUrl: cfg.target.imageUrl, name: cfg.target.name},
      smoothing,
      callbacks: {
        onCameraStatus: (status) => {
          if (status === 'failed') errorText.value = 'Камера недоступна'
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
    session = s
    started.value = true
    await s.start()
    running.value = false
  } catch {
    running.value = false
  }
}

onMounted(async () => {
  try {
    config.value = await api.arConfig(code.value)
  } catch (exception) {
    const err = exception as ApiError
    loadError.value = err?.status === 404 ? 'Проект не найден или ещё не готов.' : String(err.message || err)
  }
  collector.capabilities = await detectCapabilities()
  collector.browser = detectBrowser()
})

onBeforeUnmount(() => {
  session?.stop()
  session = null
})

const snapshot = computed<DiagnosticsSnapshot>(() => collector.snapshot())
const unavailable = computed(() => Object.values(snapshot.value.unavailable))

function exportJson() {
  download('vportal-lab.json', toJson(collector.snapshot()), 'application/json')
}

function exportCsv() {
  download('vportal-lab.csv', toCsv(collector.snapshot()), 'text/csv')
}
const unavailableCount = computed(() => Object.keys(snapshot.value.unavailable).length)

function setCutoff(value: string) {
  smoothing.positionCutoff = Number(value) || 1.6
}
function setBeta(value: string) {
  smoothing.positionBeta = Number(value) || 0.05
}
function setRotation(value: string) {
  smoothing.rotationSmoothing = Number(value) || 0.55
}
function setScale(value: string) {
  smoothing.scaleSmoothing = Number(value) || 0.7
}
</script>

<template>
  <main class="container">
    <h1>Лаборатория AR-тестов</h1>
    <p class="muted">Диагностика работы движка 8th Wall (open source) на локальном сервере.</p>

    <div class="panel" style="margin-bottom: 16px">
      <div class="row">
        <input v-model="code" type="text" placeholder="Код AR-проекта" style="max-width: 260px" />
        <button :disabled="running || !config || !!loadError" @click="start">
          {{ running ? 'Запуск…' : started ? 'Перезапуск' : 'Запустить диагностику' }}
        </button>
        <span v-if="running" class="muted small">Идёт сбор данных…</span>
      </div>
      <p v-if="loadError" class="alert warn">{{ loadError }}</p>
      <p v-if="errorText && started" class="alert">{{ errorText }}</p>
    </div>

    <div v-if="started" class="stack">
      <section class="panel">
        <h2>Показатели</h2>
        <div class="lab-grid">
          <div class="metric"><div class="label">FPS</div><div class="value">{{ snapshot.fps }}</div></div>
          <div class="metric"><div class="label">Промежуток кадра (мс)</div><div class="value">{{ snapshot.frameTimeMs }}</div></div>
          <div class="metric"><div class="label">Задержка обработки кадра (мс)</div><div class="value">{{ snapshot.latencyMs ?? 'недоступно' }}</div></div>
          <div class="metric"><div class="label">Первое распознавание (мс)</div><div class="value">{{ snapshot.firstRecognitionMs ?? 'недоступно' }}</div></div>
          <div class="metric"><div class="label">Повторное захват (мс)</div><div class="value">{{ snapshot.lastRecaptureMs ?? 'недоступно' }}</div></div>
          <div class="metric"><div class="label">Частота потери (раз)</div><div class="value">{{ snapshot.lostCount }}</div></div>
          <div class="metric"><div class="label">Сессии распознавания</div><div class="value">{{ snapshot.trackSessions }}</div></div>
          <div class="metric"><div class="label">Дрожание углов (px)</div><div class="value">{{ snapshot.jitterPx ?? 'недоступно' }}</div></div>
          <div class="metric"><div class="label">Сэмплов дрожания</div><div class="value">{{ snapshot.jitterSamples }}</div></div>
          <div class="metric"><div class="label">Разрешение камеры</div><div class="value">{{ snapshot.camera.width ? `${snapshot.camera.width}×${snapshot.camera.height}` : 'недоступно' }}</div></div>
          <div class="metric"><div class="label">Количество углов</div><div class="value">{{ snapshot.corners ? snapshot.corners.length : 0 }}</div></div>
          <div class="metric"><div class="label">Не доступно через API</div><div class="value">{{ unavailableCount }}</div></div>
        </div>

        <h2 style="margin-top: 20px">Необъяснимые показатели</h2>
        <p class="tiny muted">
          Внимание: показатели, помеченные как недоступные, не изобретены — они описаны как недоступные.
        </p>
        <ul class="small muted">
          <li v-for="(line, index) in unavailable" :key="index">{{ line }}</li>
        </ul>

        <h2 style="margin-top: 20px">Последние углы (CSS px)</h2>
        <div v-if="snapshot.corners && snapshot.corners.length" class="corner-list">
          <div v-for="(point, index) in snapshot.corners" :key="index" class="corner-item">
            x={{ point.x.toFixed(1) }}, y={{ point.y.toFixed(1) }}
          </div>
        </div>
        <p v-else class="muted small">Углы появятся, когда портрет найден.</p>

        <h2 style="margin-top: 20px">Ошибки движка</h2>
        <p v-if="!snapshot.errors.length" class="muted small">Ошибок не зафиксировано.</p>
        <ul class="small" v-else>
          <li v-for="(item, index) in snapshot.errors" :key="index">{{ item.message }}</li>
        </ul>

        <h2 style="margin-top: 20px">Экспорт результатов</h2>
        <div class="row">
          <button class="btn" @click="exportJson">JSON</button>
          <button class="btn" @click="exportCsv">CSV</button>
        </div>
      </section>

      <section class="panel">
        <h2>Регулировки трекинга</h2>
        <p class="tiny muted">
          Движок 8th Wall не отдаёт настройки сглаживания. Дополнительно применяется
          One Euro-скользящий фильтр на основе этих параметров.
        </p>
        <div class="slider-row">
          <input id="cutoff" type="range" min="0.2" max="4" step="0.1" :value="smoothing.positionCutoff" @input="setCutoff(($event.target as HTMLInputElement).value)" />
          <span class="mono">{{ smoothing.positionCutoff }} Гц</span>
        </div>
        <div class="slider-row">
          <input id="beta" type="range" min="0" max="1" step="0.01" :value="smoothing.positionBeta" @input="setBeta(($event.target as HTMLInputElement).value)" />
          <span class="mono">β={{ smoothing.positionBeta.toFixed(2) }}</span>
        </div>
        <div class="slider-row">
          <input id="rot" type="range" min="0" max="1" step="0.01" :value="smoothing.rotationSmoothing" @input="setRotation(($event.target as HTMLInputElement).value)" />
          <span class="mono">вращение={{ smoothing.rotationSmoothing.toFixed(2) }}</span>
        </div>
        <div class="slider-row">
          <input id="scale" type="range" min="0" max="1" step="0.01" :value="smoothing.scaleSmoothing" @input="setScale(($event.target as HTMLInputElement).value)" />
          <span class="mono">масштаб={{ smoothing.scaleSmoothing.toFixed(2) }}</span>
        </div>
      </section>

      <section class="panel">
        <h2>Параметры окружения</h2>
        <table>
          <tbody>
            <tr><td>Браузер</td><td>{{ snapshot.browser.browser }}</td></tr>
            <tr><td>ОС</td><td>{{ snapshot.browser.os }}</td></tr>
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
  </main>
</template>
