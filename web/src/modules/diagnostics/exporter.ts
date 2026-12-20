import type {DiagnosticsSnapshot} from './metrics'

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
    ['firstRecognitionMs', snapshot.firstRecognitionMs],
    ['lastRecaptureMs', snapshot.lastRecaptureMs],
    ['recaptureTimesMs', snapshot.recaptureTimes.join(' ')],
    ['lostCount', snapshot.lostCount],
    ['trackSessions', snapshot.trackSessions],
    ['fps', snapshot.fps],
    ['frameTimeMs', snapshot.frameTimeMs],
    ['latencyMs', snapshot.latencyMs],
    ['cameraWidth', snapshot.camera.width],
    ['cameraHeight', snapshot.camera.height],
    ['jitterPx', snapshot.jitterPx],
    ['jitterSamples', snapshot.jitterSamples],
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

export function download(name: string, content: string, type: string) {
  const blob = new Blob([content], {type})
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
