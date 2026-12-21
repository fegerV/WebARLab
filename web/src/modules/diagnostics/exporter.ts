import type {DiagnosticsSnapshot} from './metrics'
import type {TrialRecord} from './trials'

export function toJson(snapshot: DiagnosticsSnapshot): string {
  return JSON.stringify(
    {
      generator: 'V-Portal WebAR Lab',
      exportedAt: new Date().toISOString(),
      ...snapshot,
    },
    null,
    2
  )
}

const escape = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function toCsv(snapshot: DiagnosticsSnapshot): string {
  const rows: [string, unknown][] = [
    ['startedAt', snapshot.startedAt ? new Date(snapshot.startedAt).toISOString() : ''],
    ['engineId', snapshot.engine.id],
    ['engineName', snapshot.engine.name],
    ['engineVersion', snapshot.engine.version],
    ['engineStatus', snapshot.engine.status],
    ['trackingMode', snapshot.engine.trackingMode],
    ['cameraStatus', snapshot.cameraStatus],
    ['prepMs', snapshot.prepMs],
    ['durationMs', snapshot.durationMs],
    ['firstRecognitionMs', snapshot.firstRecognitionMs],
    ['lastRecaptureMs', snapshot.lastRecaptureMs],
    ['recaptureTimesMs', snapshot.recaptureTimes.join(' ')],
    ['lostCount', snapshot.lostCount],
    ['trackSessions', snapshot.trackSessions],
    ['fps', snapshot.fps],
    ['frameTimeMs', snapshot.frameTimeMs],
    ['trackerFps', snapshot.trackerFps],
    ['latencyMs', snapshot.latencyMs],
    ['cameraWidth', snapshot.camera.width],
    ['cameraHeight', snapshot.camera.height],
    ['jitterPx', snapshot.jitterPx],
    ['jitterSamples', snapshot.jitterSamples],
    ['motionMode', snapshot.motionMode],
    ['homography', snapshot.homography ? snapshot.homography.map((v) => Number(v.toFixed(6))).join(' ') : ''],
    ['pose', snapshot.pose ? JSON.stringify(snapshot.pose) : ''],
    ['webgl', snapshot.capabilities.webgl],
    ['webgl2', snapshot.capabilities.webgl2],
    ['webassembly', snapshot.capabilities.webassembly],
    ['simd', snapshot.capabilities.simd],
    ['webgpu', snapshot.capabilities.webgpu],
    ['secureContext', snapshot.capabilities.secureContext],
    ['browser', snapshot.browser.browser],
    ['os', snapshot.browser.os],
    ['webView', snapshot.browser.isWebView],
    ['screen', snapshot.browser.screen],
    ['userAgent', snapshot.browser.userAgent],
    ['errors', snapshot.errors.map((e) => e.message).join(' | ')],
    [
      'corners',
      snapshot.corners
        ? snapshot.corners.map((c) => `${c.x.toFixed(1)}:${c.y.toFixed(1)}`).join(' ')
        : '',
    ],
  ]
  return ['metric,value', ...rows.map(([key, value]) => `${escape(key)},${escape(value)}`)].join('\n')
}

const TRIAL_COLUMNS = [
  'createdAt',
  'engineId',
  'engineName',
  'engineVersion',
  'trackingMode',
  'cameraSource',
  'projectCode',
  'testImage',
  'browser',
  'os',
  'browserIsWebView',
  'deviceScreen',
  'printSize',
  'lighting',
  'distance',
  'tilt',
  'occlusion',
  'motionMode',
  'smoothingCutoff',
  'smoothingBeta',
  'smoothingRotation',
  'smoothingScale',
  'durationSec',
  'prepMs',
  'firstRecognitionMs',
  'recaptureMedianMs',
  'recaptureP95Ms',
  'recaptureCount',
  'lostCount',
  'trackSessions',
  'fps',
  'trackerFps',
  'latencyMs',
  'cameraWidth',
  'cameraHeight',
  'jitterPx',
  'jitterSamples',
  'errorCount',
] as const

function percentileOf(values: number[], p: number): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

function medianOf(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function trialRow(trial: TrialRecord): Record<(typeof TRIAL_COLUMNS)[number], unknown> {
  const s = trial.snapshot
  return {
    createdAt: trial.createdAt,
    engineId: trial.engineId,
    engineName: trial.engineName,
    engineVersion: trial.engineVersion,
    trackingMode: trial.trackingMode,
    cameraSource: trial.cameraSource,
    projectCode: trial.projectCode,
    testImage: trial.testImage,
    browser: trial.device.browser,
    os: trial.device.os,
    browserIsWebView: trial.device.isWebView,
    deviceScreen: trial.device.screen,
    printSize: trial.printSize,
    lighting: trial.lighting,
    distance: trial.distance,
    tilt: trial.tilt,
    occlusion: trial.occlusion,
    motionMode: trial.motionMode,
    smoothingCutoff: trial.smoothing.positionCutoff,
    smoothingBeta: trial.smoothing.positionBeta,
    smoothingRotation: trial.smoothing.rotationSmoothing,
    smoothingScale: trial.smoothing.scaleSmoothing,
    durationSec: trial.durationSec,
    prepMs: s.prepMs,
    firstRecognitionMs: s.firstRecognitionMs,
    recaptureMedianMs: medianOf(s.recaptureTimes),
    recaptureP95Ms: percentileOf(s.recaptureTimes, 95),
    recaptureCount: s.recaptureTimes.length,
    lostCount: s.lostCount,
    trackSessions: s.trackSessions,
    fps: s.fps,
    trackerFps: s.trackerFps,
    latencyMs: s.latencyMs,
    cameraWidth: s.camera.width,
    cameraHeight: s.camera.height,
    jitterPx: s.jitterPx,
    jitterSamples: s.jitterSamples,
    errorCount: s.errors.length,
  }
}

export function toTrialsJson(trials: TrialRecord[]): string {
  return JSON.stringify(
    {
      generator: 'V-Portal WebAR Lab',
      exportedAt: new Date().toISOString(),
      note:
        'cameraSource=virtual означает автоматический прогон с виртуальной камерой браузера и не является испытанием на физическом устройстве.',
      trials,
    },
    null,
    2
  )
}

export function toTrialsCsv(trials: TrialRecord[]): string {
  const lines = [TRIAL_COLUMNS.join(',')]
  for (const trial of trials) {
    const row = trialRow(trial)
    lines.push(TRIAL_COLUMNS.map((column) => escape(row[column])).join(','))
  }
  return lines.join('\n')
}

export function download(name: string, content: string, type: string) {
  const blob = new Blob([content], {type})
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
