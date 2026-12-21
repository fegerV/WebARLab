<script setup lang="ts">
import {api, type ApiError} from '../api/client'
import type {ArProjectConfig, SmoothingSettings, TrackingResult} from '../modules/ar/types'
import {DEFAULT_SMOOTHING} from '../modules/ar/types'
import {createEngineSession} from '../modules/ar/engineRegistry'
import type {AREngineSession} from '../modules/ar/engineAdapter'
import {VideoPlayer} from '../modules/ar/videoPlayer'
import {computed, onBeforeUnmount, onMounted, ref} from 'vue'
import {useRoute} from 'vue-router'

const route = useRoute()
const code = String(route.params.code || '')
const requestedEngine =
  typeof route.query.engine === 'string' && route.query.engine.trim()
    ? route.query.engine.trim()
    : undefined

const config = ref<ArProjectConfig | null>(null)
const loadError = ref('')
const starting = ref(false)
const started = ref(false)
const found = ref(false)
const muted = ref(true)
const centerMode = ref(false)
const errorText = ref('')
const cameraState = ref<'idle' | 'requesting' | 'ready' | 'failed'>('idle')

let session: AREngineSession | null = null
let videoPlayer: VideoPlayer | null = null
let overlayHost: HTMLElement | null = null

const smoothing: SmoothingSettings = {...DEFAULT_SMOOTHING}

const statusText = computed(() => {
  if (cameraState.value === 'requesting') return 'Запрос доступа к камере…'
  if (cameraState.value === 'failed') return 'Камера недоступна'
  if (!started.value) return 'Камера выключена'
  if (found.value) return 'Портрет найден'
  return 'Наведите камеру на портрет'
})

const showCenterOverlay = computed(
  () => centerMode.value && started.value && !found.value
)

const engineLabel = computed(() => {
  const engine = config.value?.engine
  if (!engine) return ''
  return `${engine.name} ${engine.version}`
})

function syncOverlay() {
  if (!videoPlayer) return
  if (showCenterOverlay.value) videoPlayer.showCenter()
  else videoPlayer.hideCenter()
}

onMounted(async () => {
  try {
    config.value = await api.arConfig(code, requestedEngine)
    muted.value = !config.value.project.soundDefault
    centerMode.value = config.value.project.centerFallbackDefault
    api.countView(code).catch(() => {})
  } catch (exception) {
    const err = exception as ApiError
    if (err?.status === 404) {
      loadError.value = err.message || 'AR-проект не найден или ещё не готов.'
    } else {
      loadError.value = String(err?.message || err)
    }
  }
})

onBeforeUnmount(() => {
  cleanup()
})

function cleanup() {
  session?.stop()
  session = null
  videoPlayer?.dispose()
  videoPlayer = null
  overlayHost?.remove()
  overlayHost = null
}

async function start() {
  if (!config.value || starting.value) return
  starting.value = true
  errorText.value = ''
  cameraState.value = 'requesting'

  const cfg = config.value
  const player = new VideoPlayer({url: cfg.video.url, muted: muted.value, loop: true})
  videoPlayer = player
  const host = document.createElement('div')
  host.className = 'vp-center-host'
  document.body.appendChild(host)
  overlayHost = host
  player.setOverlayHost(host)
  player.setCenterMode(centerMode.value)
  await player.play()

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
      video: player.element,
      smoothing: {...smoothing},
      callbacks: {
        onCameraStatus: (status) => {
          if (status === 'hasVideo' || status === 'hasStream') cameraState.value = 'ready'
          if (status === 'failed') cameraState.value = 'failed'
        },
        onTargetFound: (result: TrackingResult) => {
          found.value = true
          syncOverlay()
        },
        onTargetUpdated: (result: TrackingResult) => {},
        onTargetLost: () => {
          found.value = false
          // Video keeps playing: the playhead is preserved for the next capture.
          syncOverlay()
        },
        onError: (message) => {
          errorText.value = message
          cameraState.value = 'failed'
        },
      },
    })
    session = handle.session
    await handle.session.start()
    started.value = true
    if (cameraState.value === 'requesting') cameraState.value = 'ready'
  } catch (exception) {
    if (!errorText.value) {
      errorText.value = exception instanceof Error ? exception.message : String(exception)
    }
    cameraState.value = 'failed'
    cleanup()
  } finally {
    starting.value = false
  }
}

function stop() {
  cleanup()
  started.value = false
  found.value = false
  cameraState.value = 'idle'
}

function toggleSound() {
  muted.value = !muted.value
  videoPlayer?.setMuted(muted.value)
}

function toggleCenterMode() {
  centerMode.value = !centerMode.value
  videoPlayer?.setCenterMode(centerMode.value)
  syncOverlay()
}

function retry() {
  errorText.value = ''
  stop()
  setTimeout(start, 300)
}
</script>

<template>
  <div v-if="!started" class="player-start">
    <div class="player-card">
      <template v-if="loadError">
        <h1>Проект недоступен</h1>
        <p class="muted">{{ loadError }}</p>
        <p v-if="requestedEngine" class="tiny muted">
          Запрошенный движок: <span class="mono">{{ requestedEngine }}</span>. Автоматическая
          подмена движка не выполняется.
        </p>
      </template>
      <template v-else-if="!config">
        <p class="muted">Загрузка…</p>
      </template>
      <template v-else>
        <img
          v-if="config.project.image.url"
          class="player-cover"
          :src="config.project.image.url"
          :alt="config.project.title"
        />
        <div class="player-title">{{ config.project.title }}</div>
        <p class="muted small" style="margin-bottom: 0">
          {{ config.project.description || 'Наведите камеру на напечатанный портрет.' }}
        </p>
        <p class="engine-line">
          <span class="pill" :class="config.engine.status">{{ config.engine.status }}</span>
          <span class="mono small">{{ engineLabel }}</span>
        </p>
        <p v-if="config.engine.status === 'experimental'" class="alert warn small" style="text-align: left">
          Экспериментальный движок: {{ config.engine.description }}
        </p>
        <div class="player-actions">
          <button class="btn-primary" :disabled="starting" @click="start">
            {{ starting ? 'Запуск камеры…' : 'Оживить портрет' }}
          </button>
        </div>
        <p v-if="errorText" class="alert" style="margin-top: 16px; text-align: left">{{ errorText }}</p>
        <p class="tiny muted" style="margin-top: 14px">
          Нужен HTTPS и разрешение на камеру. Работает без ARCore и ARKit.
        </p>
      </template>
    </div>
  </div>

  <template v-else>
    <div class="player-hud">
      <span class="status-pill" :class="{ok: found}">{{ statusText }}</span>
      <span class="status-pill" :class="config?.engine.status">{{ engineLabel }}</span>
      <span v-if="centerMode" class="status-pill">Режим по центру</span>
    </div>

    <div v-if="errorText" class="player-error alert">{{ errorText }}</div>

    <div class="player-controls">
      <button @click="toggleSound">{{ muted ? 'Звук: выкл' : 'Звук: вкл' }}</button>
      <button @click="toggleCenterMode">
        {{ centerMode ? 'Режим: по центру' : 'Режим: на портрете' }}
      </button>
      <button v-if="errorText" @click="retry">Повторить</button>
      <button @click="stop">Выключить камеру</button>
    </div>
  </template>
</template>
