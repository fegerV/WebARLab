// Self-contained planar image tracking primitives shared by the server
// (feature target compilation) and the browser Web Worker (runtime tracking).
//
// Pipeline: FAST-9 corners on a small image pyramid, intensity-centroid
// orientation, rotated BRIEF-256 descriptors, Hamming brute-force matching with
// ratio test, normalized DLT homography, RANSAC, geometric validation of the
// four corners and pyramidal Lucas-Kanade optical flow for frame-to-frame
// tracking.
//
// This is an independent implementation. It follows the classical ORB /
// RANSAC / LK pipeline (published algorithms, not OpenCV code), so it does not
// require an OpenCV.js WebAssembly build at runtime. See docs/LIMITATIONS.md.

const DESCRIPTOR_WORDS = 8 // 256 bits
const DESCRIPTOR_BYTES = DESCRIPTOR_WORDS * 4
const PYRAMID_SCALES = [1, 0.5, 0.25]
const FAST_RADIUS = 3
const FAST_MARGIN = 16 // radius 3 + NMS 3 + BRIEF sampling radius

// Deterministic BRIEF sampling pattern: 256 point pairs inside a radius-10 disk.
const BRIEF_PAIRS = (() => {
  let state = 0x9e3779b9
  const rand = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
  const pairs = []
  while (pairs.length < 256) {
    const ax = (rand() * 2 - 1) * 10
    const ay = (rand() * 2 - 1) * 10
    const bx = (rand() * 2 - 1) * 10
    const by = (rand() * 2 - 1) * 10
    if (ax * ax + ay * ay > 100 || bx * bx + by * by > 100) continue
    if ((ax - bx) ** 2 + (ay - by) ** 2 < 9) continue
    pairs.push([ax, ay, bx, by])
  }
  return Float32Array.from(pairs.flat())
})()

function popcount(value) {
  let v = value
  v = v - ((v >>> 1) & 0x55555555)
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333)
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24
}

function hamming(a, b, offsetA, offsetB) {
  let distance = 0
  for (let i = 0; i < DESCRIPTOR_WORDS; i++) {
    distance += popcount(a[offsetA + i] ^ b[offsetB + i])
  }
  return distance
}

function downsampleBox(gray, width, height, factor) {
  const nextW = Math.max(1, Math.round(width * factor))
  const nextH = Math.max(1, Math.round(height * factor))
  const out = new Uint8Array(nextW * nextH)
  const inv = 1 / factor
  for (let y = 0; y < nextH; y++) {
    const sy0 = Math.min(height - 1, Math.floor(y * inv))
    const sy1 = Math.min(height, Math.max(sy0 + 1, Math.floor((y + 1) * inv)))
    for (let x = 0; x < nextW; x++) {
      const sx0 = Math.min(width - 1, Math.floor(x * inv))
      const sx1 = Math.min(width, Math.max(sx0 + 1, Math.floor((x + 1) * inv)))
      let sum = 0
      let count = 0
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          sum += gray[sy * width + sx]
          count++
        }
      }
      out[y * nextW + x] = count ? sum / count : 0
    }
  }
  return {data: out, width: nextW, height: nextH}
}

function buildPyramid(gray, width, height) {
  const levels = [{data: gray, width, height}]
  for (let i = 1; i < PYRAMID_SCALES.length; i++) {
    const scale = PYRAMID_SCALES[i]
    if (Math.min(width * scale, height * scale) < 36) break
    levels.push(downsampleBox(gray, width, height, scale))
  }
  return levels
}

function bilinear(gray, width, height, x, y) {
  if (x < 0 || y < 0 || x > width - 1 || y > height - 1) return -1
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const x1 = Math.min(width - 1, x0 + 1)
  const y1 = Math.min(height - 1, y0 + 1)
  const fx = x - x0
  const fy = y - y0
  const a = gray[y0 * width + x0]
  const b = gray[y0 * width + x1]
  const c = gray[y1 * width + x0]
  const d = gray[y1 * width + x1]
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
}

function fastScore(gray, width, height, x, y, threshold) {
  const center = gray[y * width + x]
  // Compass points: 0, 4, 8, 12
  const offsets = [
    [0, -3], [3, 0], [0, 3], [-3, 0],
  ]
  let bright = 0
  let dark = 0
  for (const [dx, dy] of offsets) {
    const value = gray[(y + dy) * width + (x + dx)]
    if (value > center + threshold) bright++
    else if (value < center - threshold) dark++
  }
  if (bright < 3 && dark < 3) return 0

  // Full 16-pixel circle in clockwise order.
  const ring = [
    [0, -3], [1, -3], [2, -2], [3, -1], [3, 0], [3, 1], [2, 2], [1, 3],
    [0, 3], [-1, 3], [-2, 2], [-3, 1], [-3, 0], [-3, -1], [-2, -2], [-1, -3],
  ]
  let bestBright = 0
  let bestDark = 0
  let runBright = 0
  let runDark = 0
  for (let i = 0; i < 32; i++) {
    const [dx, dy] = ring[i % 16]
    const value = gray[(y + dy) * width + (x + dx)]
    if (value > center + threshold) {
      runBright++
      if (runBright > bestBright) bestBright = runBright
      runDark = 0
    } else if (value < center - threshold) {
      runDark++
      if (runDark > bestDark) bestDark = runDark
      runBright = 0
    } else {
      runBright = 0
      runDark = 0
    }
    if (bestBright >= 9 || bestDark >= 9) break
  }
  if (bestBright < 9 && bestDark < 9) return 0
  let score = 0
  for (let i = 0; i < 16; i++) {
    const [dx, dy] = ring[i]
    score += Math.abs(gray[(y + dy) * width + (x + dx)] - center)
  }
  return score
}

function detectFast(gray, width, height, {threshold = 20, maxFeatures = 200, grid = 8} = {}) {
  const scores = new Float32Array(width * height)
  for (let y = FAST_MARGIN; y < height - FAST_MARGIN; y++) {
    for (let x = FAST_MARGIN; x < width - FAST_MARGIN; x++) {
      scores[y * width + x] = fastScore(gray, width, height, x, y, threshold)
    }
  }
  // 3x3 non-maximum suppression.
  const candidates = []
  for (let y = FAST_MARGIN; y < height - FAST_MARGIN; y++) {
    for (let x = FAST_MARGIN; x < width - FAST_MARGIN; x++) {
      const score = scores[y * width + x]
      if (score <= 0) continue
      let isMax = true
      for (let dy = -2; dy <= 2 && isMax; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (dx === 0 && dy === 0) continue
          if (scores[(y + dy) * width + (x + dx)] > score) {
            isMax = false
            break
          }
        }
      }
      if (isMax) candidates.push({x, y, score})
    }
  }
  candidates.sort((a, b) => b.score - a.score)
  // Spatial distribution: keep the strongest corners per grid cell.
  const cellW = width / grid
  const cellH = height / grid
  const perCell = Math.max(1, Math.ceil(maxFeatures / (grid * grid)))
  const cellCounts = new Uint16Array(grid * grid)
  const selected = []
  for (const point of candidates) {
    if (selected.length >= maxFeatures) break
    const cx = Math.min(grid - 1, Math.floor(point.x / cellW))
    const cy = Math.min(grid - 1, Math.floor(point.y / cellH))
    const index = cy * grid + cx
    if (cellCounts[index] >= perCell) continue
    cellCounts[index]++
    selected.push(point)
  }
  return selected
}

function orientation(gray, width, height, x, y) {
  let m10 = 0
  let m01 = 0
  for (let dy = -6; dy <= 6; dy++) {
    for (let dx = -6; dx <= 6; dx++) {
      if (dx * dx + dy * dy > 36) continue
      const value = gray[(y + dy) * width + (x + dx)]
      m10 += dx * value
      m01 += dy * value
    }
  }
  return Math.atan2(m01, m10)
}

function boxBlur3(gray, width, height) {
  // Separable 3x3 box blur. Reduces sensitivity of single-pixel BRIEF tests to
  // resampling blur (video capture, scaling) while keeping edges for FAST.
  const temp = new Uint8Array(width * height)
  const out = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      const x0 = x > 0 ? x - 1 : 0
      const x1 = x < width - 1 ? x + 1 : width - 1
      temp[row + x] = (gray[row + x0] + gray[row + x] + gray[row + x1]) / 3
    }
  }
  for (let y = 0; y < height; y++) {
    const y0 = y > 0 ? y - 1 : 0
    const y1 = y < height - 1 ? y + 1 : height - 1
    const row = y * width
    for (let x = 0; x < width; x++) {
      out[row + x] = (temp[y0 * width + x] + temp[row + x] + temp[y1 * width + x]) / 3
    }
  }
  return out
}

function describe(gray, width, height, x, y, angle) {
  const desc = new Uint32Array(DESCRIPTOR_WORDS)
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  for (let i = 0; i < 256; i++) {
    const o = i * 4
    const ax = BRIEF_PAIRS[o] * cos - BRIEF_PAIRS[o + 1] * sin
    const ay = BRIEF_PAIRS[o] * sin + BRIEF_PAIRS[o + 1] * cos
    const bx = BRIEF_PAIRS[o + 2] * cos - BRIEF_PAIRS[o + 3] * sin
    const by = BRIEF_PAIRS[o + 2] * sin + BRIEF_PAIRS[o + 3] * cos
    const va = bilinear(gray, width, height, x + ax, y + ay)
    const vb = bilinear(gray, width, height, x + bx, y + by)
    if (va >= 0 && vb >= 0 && va < vb) {
      desc[i >> 5] |= 1 << (i & 31)
    }
  }
  return desc
}

/**
 * Detect keypoints and compute descriptors across an image pyramid.
 * Coordinates are normalized to 0..1 so they are independent of image size.
 * @param {Uint8Array} gray
 * @param {number} width
 * @param {number} height
 * @param {{maxFeatures?: number, threshold?: number, grid?: number}} [options]
 */
export function detectAndDescribe(gray, width, height, options = {}) {
  const maxFeatures = options.maxFeatures ?? 400
  const threshold = options.threshold ?? 20
  const grid = options.grid ?? 8
  const levels = buildPyramid(gray, width, height)
  const perLevel = Math.max(40, Math.ceil(maxFeatures / levels.length))
  const keypoints = []
  for (let level = 0; level < levels.length; level++) {
    const img = levels[level]
    const corners = detectFast(img.data, img.width, img.height, {
      threshold: threshold * (level === 0 ? 1 : 0.85),
      maxFeatures: perLevel,
      grid,
    })
    // Orientation and descriptors are computed on a lightly smoothed copy:
    // FAST corners stay on the original pixels, while BRIEF becomes tolerant
    // to blur introduced by video capture and scaling.
    const smooth = boxBlur3(img.data, img.width, img.height)
    for (const corner of corners) {
      const angle = orientation(smooth, img.width, img.height, corner.x, corner.y)
      const desc = describe(smooth, img.width, img.height, corner.x, corner.y, angle)
      keypoints.push({
        u: corner.x / img.width,
        v: corner.y / img.height,
        level,
        angle,
        score: corner.score,
        desc,
      })
    }
  }
  return keypoints
}

/** Serialize target keypoints to a JSON-friendly structure. */
export function serializeKeypoints(keypoints) {
  return keypoints.map((kp) => {
    const bytes = new Uint8Array(kp.desc.buffer, kp.desc.byteOffset, DESCRIPTOR_BYTES)
    let binary = ''
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
    return {
      u: Number(kp.u.toFixed(5)),
      v: Number(kp.v.toFixed(5)),
      level: kp.level,
      angle: Number(kp.angle.toFixed(4)),
      score: Math.round(kp.score),
      desc: btoa(binary),
    }
  })
}

/** Restore keypoints from the target artifact JSON. */
export function deserializeKeypoints(items) {
  return items.map((item) => {
    const binary = atob(item.desc)
    const bytes = new Uint8Array(DESCRIPTOR_BYTES)
    for (let i = 0; i < DESCRIPTOR_BYTES && i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    const desc = new Uint32Array(DESCRIPTOR_WORDS)
    new Uint8Array(desc.buffer).set(bytes)
    return {u: item.u, v: item.v, level: item.level ?? 0, angle: item.angle ?? 0, score: item.score ?? 0, desc}
  })
}

/**
 * Brute-force Hamming matching with Lowe's ratio test.
 * @returns {{tx:number, ty:number, fx:number, fy:number, distance:number}[]}
 */
export function matchKeypoints(targetKeypoints, frameKeypoints, {ratio = 0.8, maxDistance = 72, maxMatches = 400} = {}) {
  if (!targetKeypoints.length || !frameKeypoints.length) return []
  const frameDescs = new Uint32Array(frameKeypoints.length * DESCRIPTOR_WORDS)
  for (let i = 0; i < frameKeypoints.length; i++) {
    frameDescs.set(frameKeypoints[i].desc, i * DESCRIPTOR_WORDS)
  }
  const matches = []
  for (const target of targetKeypoints) {
    let best = 1e9
    let second = 1e9
    let bestIndex = -1
    for (let j = 0; j < frameKeypoints.length; j++) {
      const distance = hamming(target.desc, frameDescs, 0, j * DESCRIPTOR_WORDS)
      if (distance < best) {
        second = best
        best = distance
        bestIndex = j
      } else if (distance < second) {
        second = distance
      }
    }
    if (bestIndex < 0) continue
    if (best > maxDistance) continue
    if (second < 1e8 && best > second * ratio) continue
    const frame = frameKeypoints[bestIndex]
    matches.push({tx: target.u, ty: target.v, fx: frame.u, fy: frame.v, distance: best})
  }
  matches.sort((a, b) => a.distance - b.distance)
  return matches.slice(0, maxMatches)
}

// ---- Homography -----------------------------------------------------------

function solveLinear(matrix, vector, size) {
  // Gaussian elimination with partial pivoting. matrix is size x size (array of arrays).
  const a = matrix.map((row, i) => [...row, vector[i]])
  for (let col = 0; col < size; col++) {
    let pivot = col
    for (let row = col + 1; row < size; row++) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row
    }
    if (Math.abs(a[pivot][col]) < 1e-12) return null
    if (pivot !== col) {
      const tmp = a[col]
      a[col] = a[pivot]
      a[pivot] = tmp
    }
    const div = a[col][col]
    for (let j = col; j <= size; j++) a[col][j] /= div
    for (let row = 0; row < size; row++) {
      if (row === col) continue
      const factor = a[row][col]
      if (factor === 0) continue
      for (let j = col; j <= size; j++) a[row][j] -= factor * a[col][j]
    }
  }
  const result = new Array(size)
  for (let i = 0; i < size; i++) result[i] = a[i][size]
  return result
}

function normalizePoints(points) {
  let cx = 0
  let cy = 0
  for (const p of points) {
    cx += p.x
    cy += p.y
  }
  cx /= points.length
  cy /= points.length
  let mean = 0
  for (const p of points) mean += Math.hypot(p.x - cx, p.y - cy)
  mean /= points.length
  const scale = mean > 1e-9 ? Math.SQRT2 / mean : 1
  return {
    cx,
    cy,
    scale,
    points: points.map((p) => ({x: (p.x - cx) * scale, y: (p.y - cy) * scale})),
  }
}

function multiply3(a, b) {
  const out = new Array(9)
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]
    }
  }
  return out
}

function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8]
  return {x: (H[0] * x + H[1] * y + H[2]) / w, y: (H[3] * x + H[4] * y + H[5]) / w, w}
}

/** Normalized DLT homography from 4 or more point pairs. */
export function computeHomography(src, dst) {
  if (src.length < 4 || src.length !== dst.length) return null
  const ns = normalizePoints(src)
  const nd = normalizePoints(dst)
  const rows = []
  for (let i = 0; i < ns.points.length; i++) {
    const {x, y} = ns.points[i]
    const {x: u, y: v} = nd.points[i]
    rows.push([-x, -y, -1, 0, 0, 0, u * x, u * y, u])
    rows.push([0, 0, 0, -x, -y, -1, v * x, v * y, v])
  }
  let h
  if (rows.length === 8) {
    // Exactly 4 pairs: solve 8x8 with h33 = 1.
    const matrix = rows.map((row) => row.slice(0, 8))
    const vector = rows.map((row) => -row[8])
    h = solveLinear(matrix, vector, 8)
    if (!h) return null
    h = [...h, 1]
  } else {
    // Least squares: A^T A h = 0 -> fix h33 = 1 and solve normal equations.
    const ata = Array.from({length: 8}, () => new Array(8).fill(0))
    const atb = new Array(8).fill(0)
    for (const row of rows) {
      for (let r = 0; r < 8; r++) {
        atb[r] -= row[r] * row[8]
        for (let c = 0; c < 8; c++) ata[r][c] += row[r] * row[c]
      }
    }
    h = solveLinear(ata, atb, 8)
    if (!h) return null
    h = [...h, 1]
  }
  const ts = [ns.scale, 0, -ns.scale * ns.cx, 0, ns.scale, -ns.scale * ns.cy, 0, 0, 1]
  const tdInv = [1 / nd.scale, 0, nd.cx, 0, 1 / nd.scale, nd.cy, 0, 0, 1]
  const H = multiply3(tdInv, multiply3(h, ts))
  if (!H.every((v) => Number.isFinite(v)) || Math.abs(H[8]) < 1e-12) return null
  return H.map((v) => v / H[8])
}

export function projectPoint(H, x, y) {
  return applyH(H, x, y)
}

function reprojectionError(H, src, dst) {
  const p = applyH(H, src.x, src.y)
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return 1e9
  return Math.hypot(p.x - dst.x, p.y - dst.y)
}

/**
 * RANSAC homography. Points are in the same coordinate space as `threshold`.
 * @returns {{H:number[], inliers:number, mask:boolean[], inlierRatio:number}|null}
 */
export function ransacHomography(src, dst, {threshold = 4, iterations = 300, minInliers = 8} = {}) {
  const n = src.length
  if (n < 4) return null
  let bestH = null
  let bestMask = null
  let bestCount = 0
  let state = 0x1234567 ^ (n * 2654435761)
  const rand = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
  const sampleSrc = []
  const sampleDst = []
  for (let iter = 0; iter < iterations; iter++) {
    const indices = []
    let guard = 0
    while (indices.length < 4 && guard++ < 40) {
      const idx = Math.floor(rand() * n)
      if (!indices.includes(idx)) indices.push(idx)
    }
    if (indices.length < 4) continue
    for (let i = 0; i < 4; i++) {
      sampleSrc.push(src[indices[i]])
      sampleDst.push(dst[indices[i]])
    }
    const H = computeHomography(sampleSrc, sampleDst)
    sampleSrc.length = 0
    sampleDst.length = 0
    if (!H) continue
    const mask = new Array(n)
    let count = 0
    for (let i = 0; i < n; i++) {
      const inlier = reprojectionError(H, src[i], dst[i]) <= threshold
      mask[i] = inlier
      if (inlier) count++
    }
    if (count > bestCount) {
      bestCount = count
      bestH = H
      bestMask = mask
      if (count >= n * 0.9) break
    }
  }
  if (!bestH || bestCount < minInliers) return null
  // Refine with all inliers.
  const inSrc = []
  const inDst = []
  for (let i = 0; i < n; i++) {
    if (bestMask[i]) {
      inSrc.push(src[i])
      inDst.push(dst[i])
    }
  }
  const refined = computeHomography(inSrc, inDst)
  if (refined) {
    let count = 0
    for (let i = 0; i < n; i++) {
      if (reprojectionError(refined, src[i], dst[i]) <= threshold) count++
    }
    if (count >= bestCount * 0.8) {
      bestH = refined
      bestCount = count
    }
  }
  return {H: bestH, inliers: bestCount, mask: bestMask, inlierRatio: bestCount / n}
}

function cross(ax, ay, bx, by) {
  return ax * by - ay * bx
}

/**
 * Validate the four projected target corners: convex, reasonable area and size,
 * inside the frame with a small margin, and no degenerate perspective.
 * @returns {{x:number,y:number}[]|null}
 */
export function validateCorners(H, targetW, targetH, frameW, frameH) {
  const src = [
    [0, 0],
    [targetW, 0],
    [targetW, targetH],
    [0, targetH],
  ]
  const corners = src.map(([x, y]) => applyH(H, x, y))
  if (corners.some((c) => !Number.isFinite(c.x) || !Number.isFinite(c.y))) return null
  // Convex polygon: all cross products must have the same sign.
  let sign = 0
  for (let i = 0; i < 4; i++) {
    const a = corners[i]
    const b = corners[(i + 1) % 4]
    const c = corners[(i + 2) % 4]
    const z = cross(b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y)
    if (Math.abs(z) < 1e-6) return null
    const s = Math.sign(z)
    if (sign === 0) sign = s
    else if (s !== sign) return null
  }
  let area = 0
  for (let i = 0; i < 4; i++) {
    const a = corners[i]
    const b = corners[(i + 1) % 4]
    area += a.x * b.y - b.x * a.y
  }
  area = Math.abs(area) / 2
  if (area < frameW * frameH * 0.008) return null
  const marginX = frameW * 0.2
  const marginY = frameH * 0.2
  for (const c of corners) {
    if (c.x < -marginX || c.x > frameW + marginX || c.y < -marginY || c.y > frameH + marginY) return null
  }
  const sides = []
  for (let i = 0; i < 4; i++) {
    const a = corners[i]
    const b = corners[(i + 1) % 4]
    sides.push(Math.hypot(b.x - a.x, b.y - a.y))
  }
  if (Math.min(...sides) < Math.max(12, frameW * 0.025)) return null
  const ratio = (a, b) => Math.max(a, b) / Math.max(1e-6, Math.min(a, b))
  if (ratio(sides[0], sides[2]) > 4.5 || ratio(sides[1], sides[3]) > 4.5) return null
  return corners.map((c) => ({x: c.x, y: c.y}))
}

// ---- Optical flow (pyramidal Lucas-Kanade) --------------------------------

function buildGrayPyramid(gray, width, height, levels = 3) {
  const pyramid = [{data: gray, width, height}]
  for (let i = 1; i < levels; i++) {
    const prev = pyramid[i - 1]
    if (Math.min(prev.width, prev.height) < 32) break
    pyramid.push(downsampleBox(prev.data, prev.width, prev.height, 0.5))
  }
  return pyramid
}

function sampleGray(gray, width, height, x, y) {
  if (x < 0 || y < 0 || x > width - 1 || y > height - 1) return 0
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const x1 = Math.min(width - 1, x0 + 1)
  const y1 = Math.min(height - 1, y0 + 1)
  const fx = x - x0
  const fy = y - y0
  const a = gray[y0 * width + x0]
  const b = gray[y0 * width + x1]
  const c = gray[y1 * width + x0]
  const d = gray[y1 * width + x1]
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
}

/**
 * Track points from prevGray to currGray. Returns new positions and a validity
 * mask (false when a point left the frame or the patch error is too high).
 */
export function trackPointsLK(prevGray, currGray, width, height, points, {window = 7, iterations = 10, maxError = 28} = {}) {
  const prevPyramid = buildGrayPyramid(prevGray, width, height, 3)
  const currPyramid = buildGrayPyramid(currGray, width, height, 3)
  const levels = Math.min(prevPyramid.length, currPyramid.length)
  const out = []
  const valid = []
  for (const point of points) {
    // gx/gy is the running estimate in full-resolution coordinates. The template
    // patch always stays at the original point (scaled per level); only the
    // current patch moves with the estimate.
    let gx = point.x
    let gy = point.y
    let error = 0
    let ok = true
    for (let level = levels - 1; level >= 0; level--) {
      const prev = prevPyramid[level]
      const curr = currPyramid[level]
      const scale = prev.width / width
      const ox = point.x * scale
      const oy = point.y * scale
      let px = gx * scale
      let py = gy * scale
      const w = Math.max(3, Math.round(window * Math.max(0.5, scale)))
      let converged = false
      for (let iter = 0; iter < iterations; iter++) {
        let gxx = 0
        let gxy = 0
        let gyy = 0
        let bx = 0
        let by = 0
        for (let dy = -w; dy <= w; dy++) {
          for (let dx = -w; dx <= w; dx++) {
            const tx = ox + dx
            const ty = oy + dy
            if (tx < 1 || ty < 1 || tx > prev.width - 2 || ty > prev.height - 2) continue
            const ix = (sampleGray(prev.data, prev.width, prev.height, tx + 1, ty) - sampleGray(prev.data, prev.width, prev.height, tx - 1, ty)) / 2
            const iy = (sampleGray(prev.data, prev.width, prev.height, tx, ty + 1) - sampleGray(prev.data, prev.width, prev.height, tx, ty - 1)) / 2
            const cur = sampleGray(curr.data, curr.width, curr.height, px + dx, py + dy)
            const prevValue = sampleGray(prev.data, prev.width, prev.height, tx, ty)
            const diff = prevValue - cur
            gxx += ix * ix
            gxy += ix * iy
            gyy += iy * iy
            bx += ix * diff
            by += iy * diff
          }
        }
        const det = gxx * gyy - gxy * gxy
        if (Math.abs(det) < 1e-3 || gxx + gyy < 1e-6) {
          ok = false
          break
        }
        let ddx = (gyy * bx - gxy * by) / det
        let ddy = (gxx * by - gxy * bx) / det
        // Clamp large steps (near-degenerate Hessian on low-texture patches).
        const step = Math.hypot(ddx, ddy)
        const maxStep = 1.5
        if (step > maxStep) {
          ddx *= maxStep / step
          ddy *= maxStep / step
        }
        px += ddx
        py += ddy
        if (step < 0.0025) {
          converged = true
          break
        }
      }
      if (!ok) break
      if (!converged) {
        // Did not settle: reject instead of reporting a drifting point.
        ok = false
        break
      }
      if (px < 2 || py < 2 || px > curr.width - 3 || py > curr.height - 3) {
        ok = false
        break
      }
      gx = px / scale
      gy = py / scale
      // Mean absolute patch error at this level (template at the original point).
      let sum = 0
      let count = 0
      for (let dy = -w; dy <= w; dy += 2) {
        for (let dx = -w; dx <= w; dx += 2) {
          const tx = ox + dx
          const ty = oy + dy
          if (tx < 0 || ty < 0 || tx > prev.width - 1 || ty > prev.height - 1) continue
          sum += Math.abs(
            sampleGray(prev.data, prev.width, prev.height, tx, ty) -
              sampleGray(curr.data, curr.width, curr.height, px + dx, py + dy)
          )
          count++
        }
      }
      error = count ? sum / count : 999
      if (level === 0 && error > maxError) ok = false
    }
    out.push({x: gx, y: gy})
    valid.push(ok && gx >= 0 && gy >= 0 && gx <= width - 1 && gy <= height - 1)
  }
  return {points: out, valid}
}

/**
 * Convert a homography from target pixels -> frame pixels to normalized
 * coordinates: target (u, v) in 0..1 -> frame (x, y) in 0..1.
 *
 *   Hn = diag(1 / frameW, 1 / frameH, 1) * H * diag(targetW, targetH, 1)
 *
 * Target normalized coordinates are multiplied by the target size to get
 * target pixels, then H maps them to frame pixels, which are divided by the
 * frame size. The result is normalized so Hn[8] = 1.
 */
export function normalizeHomography(H, targetW, targetH, frameW, frameH) {
  if (!H || H.length !== 9) return null
  const m = [
    H[0] * targetW, H[1] * targetH, H[2],
    H[3] * targetW, H[4] * targetH, H[5],
    H[6] * targetW, H[7] * targetH, H[8],
  ]
  const out = [
    m[0] / frameW, m[1] / frameW, m[2] / frameW,
    m[3] / frameH, m[4] / frameH, m[5] / frameH,
    m[6], m[7], m[8],
  ]
  const norm = out[8] || 1
  return out.map((v) => v / norm)
}

export const VISION_CONSTANTS = {
  DESCRIPTOR_WORDS,
  DESCRIPTOR_BYTES,
  PYRAMID_SCALES,
  FAST_RADIUS,
  FAST_MARGIN,
}
