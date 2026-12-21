// Diagnostics module for /lab.
// Everything here is measured on the client. Values the engine does not expose
// are marked as unavailable instead of being invented. Display FPS, tracker
// frequency and algorithm latency are kept separate. Target image dimensions
// are never reported as camera resolution.
import type {EngineStatus, FrameStats, ScreenPoint, TrackingResult} from '../ar/types'

export interface CapabilityReport {
  webgl: boolean
  webgl2: boolean
  webassembly: boolean
  simd: boolean
  webgpu: boolean
  secureContext: boolean
  mediaDevices: boolean
  deviceMemory: number | null
  hardwareConcurrency: number | null
}

export interface BrowserReport {
  userAgent: string
  platform: string
  os: string
  browser: string
  isWebView: boolean
  screen: string
  pixelRatio: number
}

export interface CornerSample {
  time: number
  corners: ScreenPoint[]
}

export type MotionMode = 'static' | 'moving'

export interface EngineInfo {
  id: string
  name: string
  version: string
  status: EngineStatus | string
  trackingMode: string
  license?: string
}

export interface DiagnosticsSnapshot {
  engine: EngineInfo
  cameraStatus: string
  startedAt: number | null
  prepMs: number | null
  durationMs: number
  firstRecognitionMs: number | null
  lastRecaptureMs: number | null
  recaptureTimes: number[]
  lostCount: number
  trackSessions: number
  fps: number
  frameTimeMs: number
  trackerFps: number | null
  latencyMs: number | null
  camera: {width: number | null; height: number | null; supported: boolean}
  corners: ScreenPoint[] | null
  homography: number[] | null
  pose: TrackingResult['pose'] | null
  jitterPx: number | null
  jitterSamples: number
  motionMode: MotionMode
  errors: {time: number; message: string}[]
  capabilities: CapabilityReport
  browser: BrowserReport
  unavailable: Record<string, string>
}

export async function detectCapabilities(): Promise<CapabilityReport> {
  const canvas = document.createElement('canvas')
  const gl2 = canvas.getContext('webgl2')
  const gl = gl2 || canvas.getContext('webgl')

  let simd = false
  try {
    // 0xFD 0x0F is "v128.const" prefix; if the module validates, SIMD is on.
    const bytes = new Uint8Array([
      0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0,
      65, 0, 253, 15, 26, 11,
    ])
    simd = WebAssembly.validate(bytes)
  } catch {
    simd = false
  }

  return {
    webgl: Boolean(gl),
    webgl2: Boolean(gl2),
    webassembly: typeof WebAssembly === 'object',
    simd,
    webgpu: Boolean((navigator as Navigator & {gpu?: unknown}).gpu),
    secureContext: window.isSecureContext,
    mediaDevices: Boolean(navigator.mediaDevices?.getUserMedia),
    deviceMemory: (navigator as Navigator & {deviceMemory?: number}).deviceMemory ?? null,
    hardwareConcurrency: navigator.hardwareConcurrency ?? null,
  }
}

export function detectBrowser(): BrowserReport {
  const ua = navigator.userAgent
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const isAndroid = /Android/.test(ua)
  const isWebView = /(iPhone|iPad|iPod).*AppleWebKit(?!.*Safari)/.test(ua) ||
    (/Android/.test(ua) && /(Version\/[\.\d]+.*Chrome|wv\))/.test(ua))

  let browser = 'Другой'
  if (/EdgA?\//.test(ua)) browser = 'Microsoft Edge'
  else if (/FxiOS/.test(ua)) browser = 'Firefox (iOS)'
  else if (/Firefox\//.test(ua)) browser = 'Firefox'
  else if (/CriOS/.test(ua)) browser = 'Chrome (iOS, WebKit)'
  else if (/Chrome\//.test(ua)) browser = 'Chrome'
  else if (/Safari\//.test(ua)) browser = 'Safari'
  if (isWebView) browser += ' / WebView'

  const os = isIOS
    ? 'iOS ' + (ua.match(/OS (\d+)[._](\d+)/)?.slice(1).join('.') ?? '')
    : isAndroid
      ? 'Android ' + (ua.match(/Android ([\d.]+)/)?.[1] ?? '')
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : 'Неизвестно'

  return {
    userAgent: ua,
    platform: navigator.platform,
    os: os.trim(),
    browser,
    isWebView,
    screen: `${window.screen.width}x${window.screen.height} @${window.devicePixelRatio}`,
    pixelRatio: window.devicePixelRatio,
  }
}

const JITTER_WINDOW = 90
const EMPTY_FRAME: FrameStats = {
  frameTime: 0,
  latencyMs: null,
  fps: 0,
  trackerFps: null,
  cameraWidth: null,
  cameraHeight: null,
}

export class DiagnosticsCollector {
  capabilities: CapabilityReport = {
    webgl: false,
    webgl2: false,
    webassembly: false,
    simd: false,
    webgpu: false,
    secureContext: false,
    mediaDevices: false,
    deviceMemory: null,
    hardwareConcurrency: null,
  }
  browser: BrowserReport = {
    userAgent: '',
    platform: '',
    os: '',
    browser: '',
    isWebView: false,
    screen: '',
    pixelRatio: 1,
  }
  private engine: EngineInfo = {
    id: '',
    name: '',
    version: '',
    status: '',
    trackingMode: '',
  }
  private cameraStatus = 'idle'
  private clickedAt: number | null = null
  private startedAt: number | null = null
  private prepMs: number | null = null
  private firstRecognitionMs: number | null = null
  private lostAt: number | null = null
  private recaptureTimes: number[] = []
  private lostCount = 0
  private trackSessions = 0
  private lastFound = false
  private frame: FrameStats = {...EMPTY_FRAME}
  private cornerHistory: CornerSample[] = []
  private corners: ScreenPoint[] | null = null
  private errors: {time: number; message: string}[] = []
  private motionMode: MotionMode = 'static'
  private homography: number[] | null = null
  private pose: TrackingResult['pose'] | null = null

  constructor(capabilities?: CapabilityReport, browser?: BrowserReport) {
    if (capabilities) this.capabilities = capabilities
    if (browser) this.browser = browser
  }

  /** Called when the user presses the start button. */
  start() {
    this.clickedAt = performance.now()
    this.startedAt = null
    this.prepMs = null
    this.firstRecognitionMs = null
    this.lostAt = null
    this.recaptureTimes = []
    this.lostCount = 0
    this.trackSessions = 0
    this.lastFound = false
    this.errors = []
    this.cornerHistory = []
    this.corners = null
    this.frame = {...EMPTY_FRAME}
    this.cameraStatus = 'requesting'
    this.homography = null
    this.pose = null
  }

  setEngine(engine: Partial<EngineInfo>) {
    this.engine = {...this.engine, ...engine}
  }

  setCameraStatus(status: string) {
    this.cameraStatus = status
  }

  /** Called when session.start() resolved: engine, camera and target are ready. */
  markSessionStarted() {
    const now = performance.now()
    this.startedAt = now
    this.prepMs = this.clickedAt === null ? null : Math.round(now - this.clickedAt)
  }

  // Recognition timestamps are measured from the moment the session is ready.
  markFound() {
    const now = performance.now()
    if (this.startedAt === null) {
      // A recognition arrived before the engine's start() promise resolved.
      // Treat it as immediate recognition at the ready moment (0 ms).
      this.startedAt = now
      this.firstRecognitionMs = 0
    } else if (this.firstRecognitionMs === null) {
      this.firstRecognitionMs = Math.round(now - this.startedAt)
    }
    if (this.lostAt !== null) {
      this.recaptureTimes.push(Math.round(now - this.lostAt))
      this.lostAt = null
    }
    if (!this.lastFound) this.trackSessions++
    this.lastFound = true
  }

  markLost() {
    this.lostAt = performance.now()
    if (this.lastFound) this.lostCount++
    this.lastFound = false
    this.cornerHistory = []
  }

  pushCorners(corners: ScreenPoint[] | null) {
    this.corners = corners
    if (!corners || this.motionMode !== 'static') return
    this.cornerHistory.push({time: performance.now(), corners})
    if (this.cornerHistory.length > JITTER_WINDOW) this.cornerHistory.shift()
  }

  setFrame(frame: FrameStats) {
    this.frame = frame
  }

  addError(message: string) {
    this.errors.push({time: Date.now(), message})
    if (this.errors.length > 50) this.errors.shift()
  }

  /** Stores the last engine result. Does not touch camera resolution. */
  recordTarget(result: TrackingResult) {
    this.homography = result.homography ? [...result.homography] : null
    this.pose = result.pose ? {...result.pose} : null
  }

  setMotionMode(mode: MotionMode) {
    this.motionMode = mode
    if (mode !== 'static') {
      this.cornerHistory = []
    }
  }

  /** Standard deviation of the four corner positions, in CSS pixels (static mode only). */
  jitter(): {jitter: number | null; samples: number} {
    if (this.motionMode !== 'static') return {jitter: null, samples: 0}
    const history = this.cornerHistory
    if (history.length < 10) return {jitter: null, samples: history.length}
    let sum = 0
    for (let corner = 0; corner < 4; corner++) {
      for (const axis of ['x', 'y'] as const) {
        const values = history.map((entry) => entry.corners[corner]?.[axis] ?? 0)
        const mean = values.reduce((a, b) => a + b, 0) / values.length
        const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length
        sum += Math.sqrt(variance)
      }
    }
    return {jitter: Number((sum / 8).toFixed(2)), samples: history.length}
  }

  snapshot(): DiagnosticsSnapshot {
    const {jitter, samples} = this.jitter()
    const now = performance.now()
    const cameraWidth = this.frame.cameraWidth
    const cameraHeight = this.frame.cameraHeight
    const trackerFps = this.frame.trackerFps
    const latencyMs = this.frame.latencyMs
    const unavailable: Record<string, string> = {}
    if (cameraWidth === null || cameraHeight === null) {
      unavailable.cameraResolution =
        'Разрешение камеры не отдаётся выбранным движком через публичный API. Размеры цели не подставляются вместо него.'
    }
    if (trackerFps === null) {
      unavailable.trackerFrequency =
        'Частота обновлений трекера не измеряется для этого движка отдельно от частоты отрисовки.'
    }
    if (latencyMs === null) {
      unavailable.engineLatency =
        'Внутренняя задержка алгоритма трекинга недоступна. Показана только частота отрисовки.'
    }
    if (jitter === null) {
      unavailable.jitter =
        this.motionMode === 'moving'
          ? 'Оценка дрожания отключена в режиме движения: естественное движение камеры не считается ошибкой трекинга.'
          : 'Недостаточно статичных наблюдений углов (нужно не менее 10).'
    }
    unavailable.engineInternalMetrics =
      'Внутренние метрики движка (уверенность, число инлайеров и т. п.) не входят в публичный API.'

    return {
      engine: {...this.engine},
      cameraStatus: this.cameraStatus,
      startedAt: this.startedAt ? Date.now() - (now - this.startedAt) : null,
      prepMs: this.prepMs,
      durationMs: this.startedAt ? Math.round(now - this.startedAt) : 0,
      firstRecognitionMs: this.firstRecognitionMs,
      lastRecaptureMs: this.recaptureTimes.at(-1) ?? null,
      recaptureTimes: [...this.recaptureTimes],
      lostCount: this.lostCount,
      trackSessions: this.trackSessions,
      fps: Number(this.frame.fps.toFixed(1)),
      frameTimeMs: Number(this.frame.frameTime.toFixed(2)),
      trackerFps: trackerFps === null ? null : Number(trackerFps.toFixed(1)),
      latencyMs: latencyMs === null ? null : Number(latencyMs.toFixed(2)),
      camera: {
        width: cameraWidth,
        height: cameraHeight,
        supported: cameraWidth !== null && cameraHeight !== null,
      },
      corners: this.corners,
      homography: this.homography,
      pose: this.pose,
      jitterPx: jitter,
      jitterSamples: samples,
      motionMode: this.motionMode,
      errors: [...this.errors],
      capabilities: this.capabilities,
      browser: this.browser,
      unavailable,
    }
  }
}

export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

export function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export function summarize(values: number[]): {median: number | null; p95: number | null; count: number} {
  return {
    median: median(values),
    p95: percentile(values, 95),
    count: values.length,
  }
}
