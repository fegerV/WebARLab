// Unit tests for the experimental planar tracker pipeline (no browser):
// feature target compilation (feature-worker), FAST/BRIEF matching, RANSAC
// homography, corner validation and Lucas-Kanade flow on the fixture video.
import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import {fileURLToPath} from 'node:url'
import {createReporter} from './lib/report.mjs'
import {createTargetImage, createY4m, CAMERA_WIDTH, CAMERA_HEIGHT} from './lib/fixtures.mjs'
import {
  deserializeKeypoints,
  detectAndDescribe,
  matchKeypoints,
  normalizeHomography,
  projectPoint,
  ransacHomography,
  trackPointsLK,
  validateCorners,
} from '../server/src/modules/vision/features.js'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const workerPath = path.join(rootDir, 'server', 'src', 'modules', 'image-target-compiler', 'feature-worker.js')

function readFrameGray(y4mPath, width) {
  const buf = fs.readFileSync(y4mPath)
  const headerEnd = buf.indexOf(10) + 1
  const frameStart = buf.indexOf('FRAME\n', headerEnd) + 6
  const W = CAMERA_WIDTH
  const H = CAMERA_HEIGHT
  const yPlane = buf.subarray(frameStart, frameStart + W * H)
  const height = Math.round((width * H) / W)
  const out = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sy0 = Math.floor((y * H) / height)
      const sy1 = Math.floor(((y + 1) * H) / height)
      const sx0 = Math.floor((x * W) / width)
      const sx1 = Math.floor(((x + 1) * W) / width)
      let sum = 0
      let count = 0
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          sum += yPlane[sy * W + sx]
          count++
        }
      }
      out[y * width + x] = Math.round(sum / count)
    }
  }
  return {gray: out, width, height}
}

function shiftGray(frame, dx, dy) {
  const {width, height} = frame
  const out = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = Math.min(width - 1, Math.max(0, x - dx))
      const sy = Math.min(height - 1, Math.max(0, y - dy))
      out[y * width + x] = frame.gray[sy * width + sx]
    }
  }
  return {gray: out, width, height}
}

export async function runVisionTests(report = createReporter('vision')) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vportal-vision-'))
  try {
    const imagePath = path.join(dir, 'target.png')
    const y4mPath = path.join(dir, 'frame.y4m')
    await createTargetImage(imagePath)
    await createY4m(imagePath, y4mPath, {frames: 2})

    // ---- feature-worker compiles the target artifact ----------------------
    const outDir = path.join(dir, 'out')
    const tmpDir = path.join(dir, 'tmp')
    fs.mkdirSync(outDir, {recursive: true})
    fs.mkdirSync(tmpDir, {recursive: true})
    const job = JSON.stringify({imagePath, outDir, tmpDir})
    const run = spawnSync(process.execPath, [workerPath, job], {encoding: 'utf8', timeout: 60000})
    const lines = (run.stdout || '').trim().split('\n').map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return null
      }
    }).filter(Boolean)
    const done = lines.find((line) => line.type === 'done')
    report.check(
      'feature-worker компилирует цель vportal-planar-features-v1',
      run.status === 0 && Boolean(done) && done.keypoints > 100 && done.width === 360 && done.height === 480,
      done ? `keypoints=${done.keypoints} ${done.width}x${done.height}` : run.stderr || run.stdout
    )
    if (!done) return report

    const artifact = JSON.parse(fs.readFileSync(done.featuresJson, 'utf8'))
    const targetKeypoints = deserializeKeypoints(artifact.keypoints)
    report.check(
      'артефакт цели содержит формат, размеры и дескрипторы',
      artifact.format === 'vportal-planar-features-v1' &&
        artifact.width === 360 &&
        artifact.height === 480 &&
        targetKeypoints.length === artifact.keypointCount &&
        targetKeypoints[0].desc instanceof Uint32Array &&
        targetKeypoints[0].desc.length === 8,
      `format=${artifact.format} keypoints=${targetKeypoints.length}`
    )

    // ---- detection + matching + RANSAC on the fixture camera frame --------
    const frame = readFrameGray(y4mPath, 480)
    const frameKeypoints = detectAndDescribe(frame.gray, frame.width, frame.height, {
      maxFeatures: 600,
      threshold: 20,
      grid: 8,
    })
    const matches = matchKeypoints(targetKeypoints, frameKeypoints, {ratio: 0.85, maxDistance: 80})
    const src = matches.map((m) => ({x: m.tx * artifact.width, y: m.ty * artifact.height}))
    const dst = matches.map((m) => ({x: m.fx * frame.width, y: m.fy * frame.height}))
    const ransac = ransacHomography(src, dst, {threshold: 4, iterations: 400, minInliers: 10})
    const corners = ransac ? validateCorners(ransac.H, artifact.width, artifact.height, frame.width, frame.height) : null
    report.check(
      'сопоставление FAST/BRIEF + RANSAC находит цель в кадре',
      Boolean(ransac) && ransac.inliers >= 15 && Boolean(corners),
      `keypoints=${frameKeypoints.length} matches=${matches.length} inliers=${ransac?.inliers ?? 0}`
    )
    if (corners) {
      const xs = corners.map((c) => c.x)
      const ys = corners.map((c) => c.y)
      const ok =
        Math.abs(Math.min(...xs) - 152) < 12 &&
        Math.abs(Math.max(...xs) - 328) < 12 &&
        Math.abs(Math.min(...ys) - 20) < 12 &&
        Math.abs(Math.max(...ys) - 252) < 12
      report.check(
        'проверка четырёх углов возвращает выпуклый четырёхугольник цели',
        ok,
        corners.map((c) => `(${c.x.toFixed(1)},${c.y.toFixed(1)})`).join(' ')
      )

      // Normalized homography (target 0..1 -> frame 0..1) must agree with the
      // normalized corner coordinates (regression: target size used to be
      // divided instead of multiplied).
      const Hn = normalizeHomography(ransac.H, artifact.width, artifact.height, frame.width, frame.height)
      const unit = [
        {x: 0, y: 0},
        {x: 1, y: 0},
        {x: 1, y: 1},
        {x: 0, y: 1},
      ]
      const maxErr = Hn
        ? Math.max(
            ...unit.map((u, i) => {
              const p = projectPoint(Hn, u.x, u.y)
              return Math.hypot(p.x - corners[i].x / frame.width, p.y - corners[i].y / frame.height)
            })
          )
        : Infinity
      report.check(
        'нормализованная гомография согласуется с нормализованными углами цели',
        Number.isFinite(maxErr) && maxErr < 1e-6,
        `maxErr=${Number.isFinite(maxErr) ? maxErr.toExponential(2) : 'n/a'}`
      )
    } else {
      report.fail('проверка четырёх углов возвращает выпуклый четырёхугольник цели', 'углы не вычислены')
    }

    // ---- Lucas-Kanade flow tracks the target between adjacent frames ------
    if (ransac && corners) {
      const shifted = shiftGray(frame, 5, 0)
      const grid = []
      for (let row = 0; row < 8; row++) {
        for (let col = 0; col < 6; col++) {
          grid.push({
            x: artifact.width * (0.08 + (0.84 * (col + 0.5)) / 6),
            y: artifact.height * (0.08 + (0.84 * (row + 0.5)) / 8),
          })
        }
      }
      const prevPoints = grid.map((p) => {
        const q = projectPoint(ransac.H, p.x, p.y)
        return {x: q.x, y: q.y}
      })
      const lk = trackPointsLK(frame.gray, shifted.gray, frame.width, frame.height, prevPoints)
      const flowSrc = []
      const flowDst = []
      for (let i = 0; i < grid.length; i++) {
        if (lk.valid[i]) {
          flowSrc.push(grid[i])
          flowDst.push(lk.points[i])
        }
      }
      const flowH = ransacHomography(flowSrc, flowDst, {threshold: 3, iterations: 180, minInliers: 8})
      const flowCorners = flowH
        ? validateCorners(flowH.H, artifact.width, artifact.height, frame.width, frame.height)
        : null
      const dx = flowCorners ? (flowCorners[0].x - corners[0].x) : null
      report.check(
        'оптический поток Лукаса–Канады отслеживает сдвиг кадра и уточняет гомографию',
        Boolean(flowH) && lk.valid.filter(Boolean).length >= 35 && flowH.inliers >= 20 && flowCorners !== null && Math.abs(dx - 5) < 1.5,
        `valid=${lk.valid.filter(Boolean).length}/${grid.length} inliers=${flowH?.inliers ?? 0} dx=${dx === null ? 'n/a' : dx.toFixed(2)}`
      )
    }

    // ---- blank frame must not produce a target ----------------------------
    const blank = new Uint8Array(480 * 270).fill(40)
    const blankKeypoints = detectAndDescribe(blank, 480, 270, {maxFeatures: 600, threshold: 20, grid: 8})
    const blankMatches = matchKeypoints(targetKeypoints, blankKeypoints, {ratio: 0.85, maxDistance: 80})
    report.check(
      'пустой кадр не даёт ложного распознавания',
      blankMatches.length < 8,
      `keypoints=${blankKeypoints.length} matches=${blankMatches.length}`
    )
  } finally {
    await fsp.rm(dir, {recursive: true, force: true}).catch(() => {})
  }
  return report
}

async function main() {
  const report = createReporter('vision')
  await runVisionTests(report)
  process.exitCode = report.summary() ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
