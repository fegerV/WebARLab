// Web Worker for the experimental planar tracker.
// Heavy work (FAST/BRIEF detection, Hamming matching, RANSAC homography,
// pyramidal Lucas-Kanade flow) runs here, off the main UI thread.
import {
  deserializeKeypoints,
  detectAndDescribe,
  matchKeypoints,
  projectPoint,
  ransacHomography,
  trackPointsLK,
  validateCorners,
} from '../../../../../server/src/modules/vision/features.js'
import type {VisionKeypoint, VisionPoint} from '../../../../../server/src/modules/vision/features.js'

const ctx: any = self

let targetKeypoints: VisionKeypoint[] = []
let targetWidth = 0
let targetHeight = 0
let gridPoints: VisionPoint[] = []
let prevGray: Uint8Array | null = null
let prevWidth = 0
let prevHeight = 0
let prevH: number[] | null = null
let tracking = false

function buildGrid() {
  const points: VisionPoint[] = []
  const cols = 6
  const rows = 8
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      points.push({
        x: targetWidth * (0.08 + (0.84 * (col + 0.5)) / cols),
        y: targetHeight * (0.08 + (0.84 * (row + 0.5)) / rows),
      })
    }
  }
  gridPoints = points
}

function normalizeHomography(H: number[]): number[] {
  // target px -> frame px  ==>  target normalized (0..1) -> frame normalized (0..1)
  const a = 1 / targetWidth
  const b = 1 / targetHeight
  const c = 1 / prevWidth
  const d = 1 / prevHeight
  // H * diag(a, b, 1) then diag(c, d, 1) * ...
  const m = [
    H[0] * a, H[1] * b, H[2],
    H[3] * a, H[4] * b, H[5],
    H[6] * a, H[7] * b, H[8],
  ]
  const out = [
    m[0] * c, m[1] * c, m[2] * c,
    m[3] * d, m[4] * d, m[5] * d,
    m[6], m[7], m[8],
  ]
  const norm = out[8] || 1
  return out.map((v) => v / norm)
}

function processFrame(message: any) {
  const started = performance.now()
  const width = message.width as number
  const height = message.height as number
  const gray = new Uint8Array(message.gray as ArrayBuffer)
  let found = false
  let homography: number[] | null = null
  let cornersFrame: VisionPoint[] | null = null
  let method: 'flow' | 'detect' | null = null
  let inliers = 0
  let matches = 0
  let trackMs = 0
  let detectMs = 0

  if (tracking && prevH && prevGray && prevWidth === width && prevHeight === height) {
    const t0 = performance.now()
    const prevPoints = gridPoints.map((p) => {
      const q = projectPoint(prevH as number[], p.x, p.y)
      return {x: q.x, y: q.y}
    })
    const lk = trackPointsLK(prevGray, gray, width, height, prevPoints)
    const src: VisionPoint[] = []
    const dst: VisionPoint[] = []
    for (let i = 0; i < gridPoints.length; i++) {
      if (lk.valid[i]) {
        src.push(gridPoints[i])
        dst.push(lk.points[i])
      }
    }
    if (src.length >= 10) {
      const ransac = ransacHomography(src, dst, {threshold: 3, iterations: 180, minInliers: 8})
      if (ransac) {
        const corners = validateCorners(ransac.H, targetWidth, targetHeight, width, height)
        if (corners) {
          found = true
          homography = ransac.H
          cornersFrame = corners
          method = 'flow'
          inliers = ransac.inliers
          matches = src.length
        }
      }
    }
    trackMs = performance.now() - t0
  }

  if (!found) {
    const t0 = performance.now()
    const frameKeypoints = detectAndDescribe(gray, width, height, {maxFeatures: 600, threshold: 20, grid: 8})
    const foundMatches = matchKeypoints(targetKeypoints, frameKeypoints, {ratio: 0.85, maxDistance: 80})
    matches = foundMatches.length
    if (foundMatches.length >= 8) {
      const src = foundMatches.map((m) => ({x: m.tx * targetWidth, y: m.ty * targetHeight}))
      const dst = foundMatches.map((m) => ({x: m.fx * width, y: m.fy * height}))
      const ransac = ransacHomography(src, dst, {threshold: 4, iterations: 400, minInliers: 10})
      if (ransac) {
        const corners = validateCorners(ransac.H, targetWidth, targetHeight, width, height)
        if (corners) {
          found = true
          homography = ransac.H
          cornersFrame = corners
          method = 'detect'
          inliers = ransac.inliers
        }
      }
    }
    detectMs = performance.now() - t0
  }

  prevGray = gray
  prevWidth = width
  prevHeight = height
  if (found && homography && cornersFrame) {
    prevH = homography
    tracking = true
  } else {
    prevH = null
    tracking = false
  }

  const result: any = {
    type: 'result',
    frameId: message.frameId,
    timestamp: message.timestamp,
    found,
    method,
    inliers,
    matches,
    cornersFrame: cornersFrame ? cornersFrame.map((c) => ({x: c.x, y: c.y})) : null,
    cornersNorm: cornersFrame
      ? cornersFrame.map((c) => ({x: c.x / width, y: c.y / height}))
      : null,
    homographyNorm: found && homography ? normalizeHomography(homography) : null,
    trackMs: Number(trackMs.toFixed(2)),
    detectMs: Number(detectMs.toFixed(2)),
    totalMs: Number((performance.now() - started).toFixed(2)),
  }
  ctx.postMessage(result)
}

ctx.onmessage = (event: MessageEvent) => {
  const message = event.data
  if (!message || typeof message !== 'object') return
  if (message.type === 'init') {
    try {
      targetWidth = Number(message.target.width)
      targetHeight = Number(message.target.height)
      targetKeypoints = deserializeKeypoints(message.target.keypoints)
      buildGrid()
      prevGray = null
      prevH = null
      tracking = false
      ctx.postMessage({type: 'ready', keypoints: targetKeypoints.length})
    } catch (error) {
      ctx.postMessage({type: 'error', message: error instanceof Error ? error.message : String(error)})
    }
    return
  }
  if (message.type === 'reset') {
    prevGray = null
    prevH = null
    tracking = false
    return
  }
  if (message.type === 'frame') {
    try {
      processFrame(message)
    } catch (error) {
      ctx.postMessage({
        type: 'result',
        frameId: message.frameId,
        timestamp: message.timestamp,
        found: false,
        method: null,
        inliers: 0,
        matches: 0,
        cornersFrame: null,
        cornersNorm: null,
        homographyNorm: null,
        trackMs: 0,
        detectMs: 0,
        totalMs: 0,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}
