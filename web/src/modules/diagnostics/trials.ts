// Saved comparison trials for /lab.
// A trial is a real measured session plus the conditions the tester recorded.
// Virtual camera runs (headless Chrome fake device) are stored with
// cameraSource = 'virtual' and are never mixed with physical device runs in
// the comparison table or CSV.
import type {SmoothingSettings} from '../ar/types'
import {summarize, type DiagnosticsSnapshot, type MotionMode} from './metrics'

export type CameraSource = 'physical' | 'virtual'

export interface TrialRecord {
  id: string
  createdAt: string
  projectCode: string
  engineId: string
  engineName: string
  engineVersion: string
  trackingMode: string
  cameraSource: CameraSource
  device: {
    browser: string
    os: string
    userAgent: string
    isWebView: boolean
    screen: string
    platform: string
    pixelRatio: number
  }
  testImage: string
  printSize: string
  lighting: string
  distance: string
  tilt: string
  occlusion: string
  motionMode: MotionMode
  smoothing: SmoothingSettings
  durationSec: number
  snapshot: DiagnosticsSnapshot
}

export interface TrialConditions {
  projectCode: string
  testImage: string
  printSize: string
  lighting: string
  distance: string
  tilt: string
  occlusion: string
  cameraSource: CameraSource
}

export const EMPTY_CONDITIONS: TrialConditions = {
  projectCode: '',
  testImage: '',
  printSize: '',
  lighting: '',
  distance: '',
  tilt: '',
  occlusion: '',
  cameraSource: 'physical',
}

export interface TrialProfile {
  id: string
  label: string
  hint: string
  values: Partial<TrialConditions>
}

export const TEST_PROFILES: TrialProfile[] = [
  {
    id: 'baseline',
    label: 'Базовый',
    hint: 'A4, 1.5 м, фронтально, без перекрытия',
    values: {printSize: 'A4 (210×297 мм)', distance: '1.5 м', tilt: '0°', occlusion: '0%', lighting: 'равномерное искусственное'},
  },
  {
    id: 'tilt',
    label: 'Наклон до 45°',
    hint: 'Проверка целевого порога наклона',
    values: {printSize: 'A4 (210×297 мм)', distance: '1.5 м', tilt: '45°', occlusion: '0%', lighting: 'равномерное искусственное'},
  },
  {
    id: 'occlusion',
    label: 'Перекрытие 20%',
    hint: 'Проверка целевого порога частичного перекрытия',
    values: {printSize: 'A4 (210×297 мм)', distance: '1.5 м', tilt: '0°', occlusion: '20%', lighting: 'равномерное искусственное'},
  },
  {
    id: 'far',
    label: 'Дистанция 3 м',
    hint: 'Дальняя дистанция, портрет меньшего размера в кадре',
    values: {printSize: 'A4 (210×297 мм)', distance: '3 м', tilt: '0°', occlusion: '0%', lighting: 'равномерное искусственное'},
  },
  {
    id: 'dim',
    label: 'Слабое освещение',
    hint: 'Тусклый свет, проверка деградации',
    values: {printSize: 'A4 (210×297 мм)', distance: '1.5 м', tilt: '0°', occlusion: '0%', lighting: 'слабое (сумерки)'},
  },
]

export function createTrial(
  snapshot: DiagnosticsSnapshot,
  conditions: TrialConditions,
  smoothing: SmoothingSettings
): TrialRecord {
  const id =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `trial-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    id,
    createdAt: new Date().toISOString(),
    projectCode: conditions.projectCode.trim(),
    engineId: snapshot.engine.id,
    engineName: snapshot.engine.name,
    engineVersion: snapshot.engine.version,
    trackingMode: snapshot.engine.trackingMode,
    cameraSource: conditions.cameraSource,
    device: {
      browser: snapshot.browser.browser,
      os: snapshot.browser.os,
      userAgent: snapshot.browser.userAgent,
      isWebView: snapshot.browser.isWebView,
      screen: snapshot.browser.screen,
      platform: snapshot.browser.platform,
      pixelRatio: snapshot.browser.pixelRatio,
    },
    testImage: conditions.testImage.trim(),
    printSize: conditions.printSize.trim(),
    lighting: conditions.lighting.trim(),
    distance: conditions.distance.trim(),
    tilt: conditions.tilt.trim(),
    occlusion: conditions.occlusion.trim(),
    motionMode: snapshot.motionMode,
    smoothing: {...smoothing},
    durationSec: Number((snapshot.durationMs / 1000).toFixed(1)),
    snapshot,
  }
}

const STORAGE_KEY = 'vportal-lab-trials-v1'

export function loadTrials(): TrialRecord[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is TrialRecord =>
        item && typeof item === 'object' && typeof item.id === 'string' && item.snapshot && item.engineId
    )
  } catch {
    return []
  }
}

export function saveTrials(trials: TrialRecord[]) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(trials.slice(-200)))
  } catch {
    // Storage may be unavailable (private mode / quota); trials stay in memory.
  }
}

export interface MetricSummary {
  median: number | null
  p95: number | null
  count: number
}

export interface TrialSummaryRow {
  engineId: string
  engineName: string
  engineVersion: string
  trackingMode: string
  cameraSource: CameraSource
  runs: number
  firstRecognition: MetricSummary
  recapture: MetricSummary
  fps: MetricSummary
  trackerFps: MetricSummary
  latencyMs: MetricSummary
  jitterPx: MetricSummary
  lostCount: MetricSummary
  durationSec: number
  errors: number
}

/**
 * Groups trials by engine + version + camera source. Median and p95 are
 * computed over the actual observations; counts show how many observations
 * each metric is based on.
 */
export function summarizeTrials(trials: TrialRecord[]): TrialSummaryRow[] {
  const groups = new Map<string, TrialRecord[]>()
  for (const trial of trials) {
    const key = `${trial.engineId}@${trial.engineVersion}|${trial.cameraSource}`
    const list = groups.get(key)
    if (list) list.push(trial)
    else groups.set(key, [trial])
  }
  const rows: TrialSummaryRow[] = []
  for (const list of groups.values()) {
    const first = list[0]
    const firstValues: number[] = []
    const recaptureValues: number[] = []
    const fpsValues: number[] = []
    const trackerValues: number[] = []
    const latencyValues: number[] = []
    const jitterValues: number[] = []
    const lostValues: number[] = []
    let duration = 0
    let errors = 0
    for (const trial of list) {
      const s = trial.snapshot
      if (s.firstRecognitionMs !== null) firstValues.push(s.firstRecognitionMs)
      recaptureValues.push(...s.recaptureTimes)
      if (s.fps > 0) fpsValues.push(s.fps)
      if (s.trackerFps !== null) trackerValues.push(s.trackerFps)
      if (s.latencyMs !== null) latencyValues.push(s.latencyMs)
      if (s.jitterPx !== null) jitterValues.push(s.jitterPx)
      lostValues.push(s.lostCount)
      duration += trial.durationSec
      errors += s.errors.length
    }
    rows.push({
      engineId: first.engineId,
      engineName: first.engineName,
      engineVersion: first.engineVersion,
      trackingMode: first.trackingMode,
      cameraSource: first.cameraSource,
      runs: list.length,
      firstRecognition: summarize(firstValues),
      recapture: summarize(recaptureValues),
      fps: summarize(fpsValues),
      trackerFps: summarize(trackerValues),
      latencyMs: summarize(latencyValues),
      jitterPx: summarize(jitterValues),
      lostCount: summarize(lostValues),
      durationSec: Number(duration.toFixed(1)),
      errors,
    })
  }
  return rows.sort(
    (a, b) =>
      a.engineId.localeCompare(b.engineId) || a.cameraSource.localeCompare(b.cameraSource)
  )
}

export function formatMetric(summary: MetricSummary, unit = ''): string {
  if (!summary.count || summary.median === null) return '—'
  const med = summary.median >= 100 ? Math.round(summary.median) : Number(summary.median.toFixed(2))
  const p95 = summary.p95 === null ? null : summary.p95 >= 100 ? Math.round(summary.p95) : Number(summary.p95.toFixed(2))
  return `${med}${unit} / p95 ${p95}${unit} (n=${summary.count})`
}
