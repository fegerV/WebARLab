// Experimental planar tracker (engine id: opencv-wasm).
//
// The full pipeline (FAST-9 + rotated BRIEF-256, Hamming matching with ratio
// test, RANSAC homography, four-corner validation, pyramidal Lucas-Kanade flow,
// re-detection on loss) runs in a Web Worker using our own JS implementation
// in server/src/modules/vision/features.js.
//
// It is NOT an OpenCV.js WebAssembly build: no suitable opencv.js WASM build is
// available in the offline environment. The identifier is kept for comparison
// with the planned OpenCV WASM engine; the adapter is marked "experimental"
// and reports only a 2D homography (pose stays null).
import type {AREngineSession} from './engineAdapter'
import type {ARSessionOptions} from './types'
import type {FrameStats, ScreenPoint, SmoothingSettings, TrackingResult} from './types'
import {describeCameraError} from './cameraError'
import {PerspectiveVideoRenderer} from './opencv/perspectiveRenderer'

interface WorkerResult {
  type: 'result'
  frameId: number
  timestamp: number
  found: boolean
  method: 'flow' | 'detect' | null
  inliers: number
  matches: number
  cornersNorm: {x: number; y: number}[] | null
  homographyNorm: number[] | null
  trackMs: number
  detectMs: number
  totalMs: number
  error?: string
}

const PROCESS_WIDTH = 480
const TARGET_FRAME_INTERVAL = 66 // ~15 processed frames per second

export class OpenCVWasmSession implements AREngineSession {
  private options: ARSessionOptions
  private callbacks: NonNullable<ARSessionOptions['callbacks']>
  private smoothing: SmoothingSettings
  private video: HTMLVideoElement | null = null
  private overlay: HTMLCanvasElement | null = null
  private renderer: PerspectiveVideoRenderer | null = null
  private worker: Worker | null = null
  private procCanvas: HTMLCanvasElement | null = null
  private procCtx: CanvasRenderingContext2D | null = null
  private stream: MediaStream | null = null
  private running = false
  private starting = false
  private paused = false
  private targetWidth = 1
  private targetHeight = 1
  private procWidth = PROCESS_WIDTH
  private procHeight = 270
  private timer: number | null = null
  private raf: number | null = null
  private busy = false
  private frameId = 0
  private frameSentAt = new Map<number, number>()
  private visible = false
  private missCount = 0
  private smoothed: ScreenPoint[] | null = null
  private lastSmoothTime = 0
  private trackingResult: TrackingResult | null = null
  private frameTimes: number[] = []
  private lastFrameAt = 0
  private resultTimes: number[] = []
  private lastLatency: number | null = null
  private startedAt = 0
  private firstFoundAt: number | null = null
  private fatalWorkerError = false

  constructor(options: ARSessionOptions) {
    this.options = options
    this.callbacks = options.callbacks || {}
    this.smoothing = {
      ...(options.smoothing || {
        positionCutoff: 1.6,
        positionBeta: 0.05,
        rotationSmoothing: 0.55,
        scaleSmoothing: 0.7,
      }),
    }
  }

  async start(): Promise<void> {
    if (this.running || this.starting) return
    this.starting = true
    const {target, callbacks} = this.options

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error(
          window.isSecureContext
            ? 'Браузер не поддерживает доступ к камере.'
            : 'Камера доступна только по HTTPS. Откройте страницу по защищённому адресу.'
        )
      }
      if (!target.url) throw new Error('Не задан URL цели трекера')

      const response = await fetch(target.url, {credentials: 'same-origin'})
      if (!response.ok) {
        throw new Error(
          response.status === 404
            ? 'Цель для экспериментального трекера не найдена. Соберите её в админ-панели.'
            : `Не удалось загрузить цель трекера (HTTP ${response.status})`
        )
      }
      const artifact = await response.json()
      if (artifact?.format !== 'vportal-planar-features-v1' || !Array.isArray(artifact.keypoints)) {
        throw new Error('Файл цели не является описанием признаков vportal-planar-features-v1')
      }
      this.targetWidth = Number(artifact.width) || 1
      this.targetHeight = Number(artifact.height) || 1

      // ---- worker ---------------------------------------------------------
      const worker = new Worker(new URL('./opencv/trackerWorker.ts', import.meta.url), {
        type: 'module',
      })
      this.worker = worker
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          reject(new Error('Web Worker трекера не ответил за 10 секунд'))
        }, 10000)
        const onMessage = (event: MessageEvent) => {
          const message = event.data
          if (message?.type === 'ready') {
            window.clearTimeout(timer)
            worker.removeEventListener('message', onMessage)
            resolve()
          } else if (message?.type === 'error') {
            window.clearTimeout(timer)
            worker.removeEventListener('message', onMessage)
            reject(new Error(message.message || 'Ошибка инициализации трекера'))
          }
        }
        worker.addEventListener('message', onMessage)
        worker.addEventListener('error', (event) => {
          window.clearTimeout(timer)
          reject(new Error(event.message || 'Ошибка Web Worker трекера'))
        })
        worker.postMessage({
          type: 'init',
          target: {width: this.targetWidth, height: this.targetHeight, keypoints: artifact.keypoints},
        })
      })
      worker.onmessage = (event: MessageEvent) => this.handleWorkerResult(event.data)

      // ---- camera ---------------------------------------------------------
      callbacks?.onCameraStatus?.('requesting')
      const video = document.createElement('video')
      video.className = 'vp-ar-camera'
      video.playsInline = true
      video.muted = true
      video.setAttribute('playsinline', '')
      video.setAttribute('muted', '')
      document.body.appendChild(video)
      this.video = video

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: {ideal: 'environment'},
          width: {ideal: 1280},
          height: {ideal: 720},
        },
      })
      this.stream = stream
      callbacks?.onCameraStatus?.('hasStream')
      video.srcObject = stream
      await new Promise<void>((resolve) => {
        if (video.readyState >= 1) {
          resolve()
          return
        }
        const onLoaded = () => {
          video.removeEventListener('loadedmetadata', onLoaded)
          resolve()
        }
        video.addEventListener('loadedmetadata', onLoaded)
        window.setTimeout(onLoaded, 3000)
      })
      await video.play().catch(() => {})
      callbacks?.onCameraStatus?.('hasVideo')

      // ---- overlay renderer ----------------------------------------------
      const overlay = document.createElement('canvas')
      overlay.className = 'vp-ar-overlay'
      document.body.appendChild(overlay)
      this.overlay = overlay
      const renderer = new PerspectiveVideoRenderer(overlay)
      if (!renderer.available) throw new Error('WebGL недоступен: невозможно наложить видео на цель')
      this.renderer = renderer

      const procCanvas = document.createElement('canvas')
      const vw = video.videoWidth || 1280
      const vh = video.videoHeight || 720
      this.procWidth = PROCESS_WIDTH
      this.procHeight = Math.max(2, Math.round((PROCESS_WIDTH * vh) / vw))
      procCanvas.width = this.procWidth
      procCanvas.height = this.procHeight
      this.procCanvas = procCanvas
      this.procCtx = procCanvas.getContext('2d', {willReadFrequently: true})

      this.startedAt = performance.now()
      this.firstFoundAt = null
      this.visible = false
      this.missCount = 0
      this.smoothed = null
      this.trackingResult = null
      this.frameTimes = []
      this.resultTimes = []
      this.lastLatency = null
      this.fatalWorkerError = false
      this.running = true
      this.paused = false
      this.scheduleFrame(0)
      this.startRenderLoop()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const text = /камер|getUserMedia|Permission|NotFound|NotReadable/i.test(message)
        ? describeCameraError(error)
        : message
      callbacks?.onCameraStatus?.('failed')
      callbacks?.onError?.(text)
      this.stop()
      throw error instanceof Error ? error : new Error(text)
    } finally {
      this.starting = false
    }
  }

  private scheduleFrame(delay: number) {
    if (!this.running || this.paused) return
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => this.captureFrame(), Math.max(0, delay))
  }

  private captureFrame() {
    this.timer = null
    if (!this.running || this.paused || this.busy) return
    const video = this.video
    const ctx = this.procCtx
    const worker = this.worker
    if (!video || !ctx || !worker) return
    if (video.readyState < 2 || !video.videoWidth) {
      this.scheduleFrame(60)
      return
    }
    try {
      ctx.drawImage(video, 0, 0, this.procWidth, this.procHeight)
      const image = ctx.getImageData(0, 0, this.procWidth, this.procHeight)
      const pixels = image.data
      const count = this.procWidth * this.procHeight
      const gray = new Uint8Array(count)
      for (let i = 0, p = 0; i < count; i++, p += 4) {
        gray[i] = (pixels[p] * 77 + pixels[p + 1] * 150 + pixels[p + 2] * 29) >> 8
      }
      const frameId = ++this.frameId
      this.frameSentAt.set(frameId, performance.now())
      this.busy = true
      worker.postMessage(
        {
          type: 'frame',
          frameId,
          width: this.procWidth,
          height: this.procHeight,
          gray: gray.buffer,
          timestamp: performance.now(),
        },
        [gray.buffer]
      )
    } catch (error) {
      this.busy = false
      this.callbacks.onError?.(
        `Ошибка захвата кадра: ${error instanceof Error ? error.message : String(error)}`
      )
      this.scheduleFrame(120)
    }
  }

  private handleWorkerResult(result: WorkerResult) {
    if (!result || result.type !== 'result') return
    this.busy = false
    const now = performance.now()
    const sentAt = this.frameSentAt.get(result.frameId)
    this.frameSentAt.delete(result.frameId)
    if (result.frameId < this.frameId - 30) this.frameSentAt.clear()
    if (result.error) {
      if (!this.fatalWorkerError) {
        this.fatalWorkerError = true
        this.callbacks.onError?.(`Ошибка трекера: ${result.error}`)
      }
    }
    if (!this.running) return

    this.resultTimes.push(now)
    while (this.resultTimes.length && now - this.resultTimes[0] > 2000) this.resultTimes.shift()
    this.lastLatency = result.totalMs

    if (result.found && result.cornersNorm) {
      this.missCount = 0
      const screen = result.cornersNorm.map((point) => this.mapNormToScreen(point.x, point.y))
      const corners = this.applySmoothing(screen, now)
      const tracking: TrackingResult = {
        name: this.options.target.name,
        pose: null,
        homography: result.homographyNorm,
        width: this.targetWidth,
        height: this.targetHeight,
      }
      this.trackingResult = tracking
      if (!this.visible) {
        this.visible = true
        if (this.firstFoundAt === null) this.firstFoundAt = now
        this.callbacks.onTargetFound?.(tracking)
      } else {
        this.callbacks.onTargetUpdated?.(tracking)
      }
      this.callbacks.onCorners?.(corners)
    } else {
      this.missCount++
      if (this.visible && this.missCount >= 2) {
        this.visible = false
        this.smoothed = null
        this.trackingResult = null
        this.callbacks.onCorners?.(null)
        this.callbacks.onTargetLost?.()
      }
    }

    const elapsed = sentAt ? now - sentAt : 0
    this.scheduleFrame(Math.max(0, TARGET_FRAME_INTERVAL - elapsed))
  }

  private mapNormToScreen(u: number, v: number): ScreenPoint {
    const cw = window.innerWidth
    const ch = window.innerHeight
    const video = this.video
    const vw = video?.videoWidth || cw
    const vh = video?.videoHeight || ch
    // The camera preview uses object-fit: cover.
    const scale = Math.max(cw / vw, ch / vh)
    const dw = vw * scale
    const dh = vh * scale
    const ox = (cw - dw) / 2
    const oy = (ch - dh) / 2
    return {x: ox + u * dw, y: oy + v * dh}
  }

  private applySmoothing(next: ScreenPoint[], now: number): ScreenPoint[] {
    if (!this.smoothed || this.smoothed.length !== 4) {
      this.smoothed = next.map((p) => ({...p}))
      this.lastSmoothTime = now
      return this.smoothed
    }
    const dt = Math.min(0.2, Math.max(0.001, (now - this.lastSmoothTime) / 1000))
    this.lastSmoothTime = now
    const prev = this.smoothed
    const size = Math.max(20, Math.hypot(prev[1].x - prev[0].x, prev[1].y - prev[0].y))
    let shift = 0
    for (let i = 0; i < 4; i++) {
      shift += Math.hypot(next[i].x - prev[i].x, next[i].y - prev[i].y)
    }
    const speed = shift / 4 / size
    const settings = this.smoothing
    const cutoff = Math.max(
      0.05,
      settings.positionCutoff *
        (1 - Math.min(0.9, settings.rotationSmoothing)) *
        (1 + speed * settings.positionBeta * 200)
    )
    const tau = 1 / (2 * Math.PI * cutoff)
    const baseAlpha = 1 / (1 + tau / dt)
    const alpha = Math.min(
      1,
      Math.max(0.02, baseAlpha * (1 - Math.min(0.5, settings.scaleSmoothing * 0.4)))
    )
    this.smoothed = next.map((p, i) => ({
      x: prev[i].x + alpha * (p.x - prev[i].x),
      y: prev[i].y + alpha * (p.y - prev[i].y),
    }))
    return this.smoothed
  }

  private startRenderLoop() {
    const loop = () => {
      if (!this.running || this.paused) return
      const now = performance.now()
      if (this.lastFrameAt) {
        this.frameTimes.push(now - this.lastFrameAt)
        if (this.frameTimes.length > 120) this.frameTimes.shift()
      }
      this.lastFrameAt = now
      const renderer = this.renderer
      const overlay = this.overlay
      if (renderer && overlay) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2)
        const width = Math.max(1, Math.round(window.innerWidth * dpr))
        const height = Math.max(1, Math.round(window.innerHeight * dpr))
        renderer.resize(width, height)
        const corners = this.visible && this.smoothed
          ? this.smoothed.map((p) => ({x: p.x * dpr, y: p.y * dpr}))
          : null
        renderer.draw(this.options.video || null, corners, width, height)
      }
      this.reportFrame(now)
      this.raf = window.requestAnimationFrame(loop)
    }
    this.raf = window.requestAnimationFrame(loop)
  }

  private reportFrame(now: number) {
    const sorted = [...this.frameTimes].sort((a, b) => a - b)
    const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0
    const average = this.frameTimes.length
      ? this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length
      : 0
    let trackerFps: number | null = null
    if (this.resultTimes.length >= 2) {
      const span = (this.resultTimes[this.resultTimes.length - 1] - this.resultTimes[0]) / 1000
      if (span > 0.2) trackerFps = Number(((this.resultTimes.length - 1) / span).toFixed(1))
    }
    const video = this.video
    const stats: FrameStats = {
      frameTime: average,
      latencyMs: this.lastLatency,
      fps: median > 0 ? Math.min(120, 1000 / median) : 0,
      trackerFps,
      cameraWidth: video?.videoWidth || null,
      cameraHeight: video?.videoHeight || null,
    }
    this.callbacks.onFrame?.(stats)
  }

  setSmoothing(settings: Partial<SmoothingSettings>) {
    this.smoothing = {...this.smoothing, ...settings}
  }

  tracking(): TrackingResult | null {
    return this.trackingResult
  }

  pause() {
    if (!this.running || this.paused) return
    this.paused = true
    if (this.timer !== null) {
      window.clearTimeout(this.timer)
      this.timer = null
    }
    if (this.raf !== null) {
      window.cancelAnimationFrame(this.raf)
      this.raf = null
    }
    this.video?.pause()
    this.renderer?.clear()
  }

  resume() {
    if (!this.running || !this.paused) return
    this.paused = false
    this.video?.play().catch(() => {})
    this.lastFrameAt = 0
    this.scheduleFrame(0)
    this.startRenderLoop()
  }

  stop() {
    this.running = false
    this.starting = false
    this.paused = false
    if (this.timer !== null) {
      window.clearTimeout(this.timer)
      this.timer = null
    }
    if (this.raf !== null) {
      window.cancelAnimationFrame(this.raf)
      this.raf = null
    }
    try {
      this.worker?.terminate()
    } catch {
      // Ignore.
    }
    this.worker = null
    try {
      this.stream?.getTracks().forEach((track) => track.stop())
    } catch {
      // Ignore.
    }
    this.stream = null
    if (this.video) {
      this.video.pause()
      this.video.srcObject = null
      this.video.remove()
      this.video = null
    }
    this.renderer?.dispose()
    this.renderer = null
    this.overlay?.remove()
    this.overlay = null
    if (this.procCanvas) {
      this.procCanvas.width = 0
      this.procCanvas.height = 0
    }
    this.procCanvas = null
    this.procCtx = null
    this.frameSentAt.clear()
    this.visible = false
    this.smoothed = null
    this.trackingResult = null
    this.missCount = 0
    this.busy = false
  }
}
