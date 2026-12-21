// Diagnostics module for /lab.
// Everything here is measured on the client. Values the engine does not expose
// are marked as unavailable instead of being invented.
import type {FrameStats, ScreenPoint, TrackingResult} from '../ar/types'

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

export interface DiagnosticsSnapshot {
  startedAt: number | null
  firstRecognitionMs: number | null
  lastRecaptureMs: number | null
  recaptureTimes: number[]
  lostCount: number
  trackSessions: number
  fps: number
  frameTimeMs: number
  latencyMs: number | null
  camera: {width: number | null; height: number | null; supported: boolean}
  corners: ScreenPoint[] | null
  jitterPx: number | null
  jitterSamples: number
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

  const os = isIOS ? 'iOS ' + (ua.match(/OS (\d+)[._](\d+)/)?.slice(1).join('.') ?? '') : isAndroid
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

export class DiagnosticsCollector {
  capabilities: CapabilityReport
  browser: BrowserReport
  private startedAt: number | null = null
  private firstRecognitionMs: number | null = null
  private lostAt: number | null = null
  private recaptureTimes: number[] = []
  private lostCount = 0
  private trackSessions = 0
  private lastFound = false
  private frame: FrameStats = {frameTime: 0, latencyMs: null, fps: 0, cameraWidth: null, cameraHeight: null}
  private cornerHistory: CornerSample[] = []
  private corners: ScreenPoint[] | null = null
  private errors: {time: number; message: string}[] = []

  constructor(capabilities?: CapabilityReport, browser?: BrowserReport) {
    if (capabilities) this.capabilities = capabilities
    if (browser) this.browser = browser
  }

  start() {
    this.startedAt = performance.now()
    this.firstRecognitionMs = null
    this.recaptureTimes = []
    this.lostCount = 0
    this.trackSessions = 0
    this.lastFound = false
    this.errors = []
    this.cornerHistory = []
  }

  // The engine does not report its own recognition latency, so these two values
  // are measured from our own start() call and lost/found events.
  markFound() {
    const now = performance.now()
    if (this.startedAt !== null && this.firstRecognitionMs === null) {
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
    if (!corners) return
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

  recordTarget(result: TrackingResult) {
    // Forward tracking result fields into the diagnostics snapshot when the
    // engine does not expose camera resolution or internal latency separately.
    if (result.width > 0 && result.height > 0 && this.frame.cameraWidth === null) {
      this.frame.cameraWidth = result.width
      this.frame.cameraHeight = result.height
    }
  }

  /** Standard deviation of the four corner positions, in CSS pixels. */
  jitter(): {jitter: number | null; samples: number} {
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
    return {
      startedAt: this.startedAt ? Date.now() - (performance.now() - this.startedAt) : null,
      firstRecognitionMs: this.firstRecognitionMs,
      lastRecaptureMs: this.recaptureTimes.at(-1) ?? null,
      recaptureTimes: [...this.recaptureTimes],
      lostCount: this.lostCount,
      trackSessions: this.trackSessions,
      fps: Number(this.frame.fps.toFixed(1)),
      frameTimeMs: Number(this.frame.frameTime.toFixed(2)),
      latencyMs: this.frame.latencyMs === null ? null : Number(this.frame.latencyMs.toFixed(2)),
      camera: {width: this.frame.cameraWidth, height: this.frame.cameraHeight, supported: false},
      corners: this.corners,
      jitterPx: jitter,
      jitterSamples: samples,
      errors: [...this.errors],
      capabilities: this.capabilities,
      browser: this.browser,
      unavailable: {
        cameraResolution: 'Разрешение камеры: движок 0.1.0 не отдаёт его через публичный API.',
        engineLatency:
          'Задержка распознавания внутри движка недоступна. Показана задержка обработки кадра приложением.',
        engineJitter:
          'Внутренние метрики трекинга недоступны. Дрожание измеряется по экранным координатам углов.',
      },
    }
  }
}
