<script setup lang="ts">
import {api, type ApiError} from '../api/client'
import type {ArProjectConfig, SmoothingSettings, TrackingResult} from '../modules/ar/types'
import {DEFAULT_SMOOTHING} from '../modules/ar/types'
import {eighthWallAdapter} from '../modules/ar/eighthWallAdapter'
import type {AREngineSession} from '../modules/ar/engineAdapter'
import {VideoPlayer} from '../modules/ar/videoPlayer'
import {computed, onBeforeUnmount, onMounted, ref} from 'vue'
import {useRoute} from 'vue-router'

const route = useRoute()
const code = String(route.params.code || '')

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

function syncOverlay() {
  if (!videoPlayer) return
  if (showCenterOverlay.value) videoPlayer.showCenter()
  else videoPlayer.hideCenter()
}

onMounted(async () => {
  try {
    config.value = await api.arConfig(code)
    muted.value = !config.value.project.soundDefault
    centerMode.value = config.value.project.centerFallbackDefault
    api.countView(code).catch(() => {})
  } catch (exception) {
    const err = exception as ApiError
    loadError.value = err?.status === 404 ? 'AR-проект не найден или ещё не готов.' : String(err.message || err)
  }
})

onBeforeUnmount(() => {
  session?.stop()
  session = null
  videoPlayer?.dispose()
  videoPlayer = null
})

async function start() {
  if (!config.value || starting.value) return
  starting.value = true
  errorText.value = ''
  cameraState.value = 'requesting'

  const videoUrl = config.value.video.url
  videoPlayer = new VideoPlayer({url: videoUrl, muted: muted.value, loop: true})
  overlayHost = document.createElement('div')
  overlayHost.className = 'vp-center-host'
  document.body.appendChild(overlayHost)
  videoPlayer.setOverlayHost(overlayHost)
  videoPlayer.setCenterMode(centerMode.value)
  await videoPlayer.play()

  const adapter = eighthWallAdapter
  session = adapter.createSession({
    engine: config.value.engine,
    target: {
      jsonUrl: config.value.target.jsonUrl,
      imageUrl: config.value.target.imageUrl,
      name: config.value.target.name,
    },
    video: videoPlayer.element,
    smoothing,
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

  try {
    await session.start()
    started.value = true
    cameraState.value = cameraState.value === 'requesting' ? 'ready' : cameraState.value
  } catch {
    // onError already set the message.
  } finally {
    starting.value = false
  }
}

async function stop() {
  session?.stop()
  session = null
  videoPlayer?.dispose()
  videoPlayer = null
  overlayHost?.remove()
  overlayHost = null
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
