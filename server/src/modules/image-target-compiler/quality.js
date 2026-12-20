// Heuristic image suitability estimate.
// The 8th Wall engine has no public API that scores an image, so this is our own
// estimate. It measures contrast, edge density and the spread of detail.
// The result is a guide, not a guarantee of tracking quality.
import sharp from 'sharp'

const GRID = 4
const SIZE = 128

export async function assessImage(file, source) {
  const {data, info} = await sharp(file)
    .rotate()
    .resize({width: SIZE, height: SIZE, fit: 'inside'})
    .grayscale()
    .raw()
    .toBuffer({resolveWithObject: true})

  const width = info.width
  const height = info.height
  const lum = (x, y) => data[Math.min(height - 1, y) * width + Math.min(width - 1, x)]

  // Sobel edges.
  const edges = new Float32Array(width * height)
  let edgeSum = 0
  let edgeMax = 0
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const gx =
        -lum(x - 1, y - 1) - 2 * lum(x - 1, y) - lum(x - 1, y + 1) +
        lum(x + 1, y - 1) + 2 * lum(x + 1, y) + lum(x + 1, y + 1)
      const gy =
        -lum(x - 1, y - 1) - 2 * lum(x, y - 1) - lum(x + 1, y - 1) +
        lum(x - 1, y + 1) + 2 * lum(x, y + 1) + lum(x + 1, y + 1)
      const magnitude = Math.sqrt(gx * gx + gy * gy) / 4
      edges[y * width + x] = magnitude
      edgeSum += magnitude
      if (magnitude > edgeMax) edgeMax = magnitude
    }
  }

  const pixels = width * height
  const edgeDensity = edgeSum / pixels

  // Contrast from a 256-bin histogram.
  const histogram = new Array(256).fill(0)
  for (let i = 0; i < data.length; i++) histogram[data[i]]++
  const percentile = (p) => {
    let acc = 0
    for (let i = 0; i < 256; i++) {
      acc += histogram[i]
      if (acc >= pixels * p) return i
    }
    return 255
  }
  const p5 = percentile(0.05)
  const p95 = percentile(0.95)
  const dynamicRange = p95 - p5

  // Detail spread over a grid: repetitive or empty regions score lower.
  const cellEdge = new Array(GRID * GRID).fill(0)
  const cellCount = new Array(GRID * GRID).fill(0)
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const cell = Math.min(GRID - 1, Math.floor((y / height) * GRID)) * GRID +
        Math.min(GRID - 1, Math.floor((x / width) * GRID))
      cellEdge[cell] += edges[y * width + x]
      cellCount[cell]++
    }
  }
  const cells = cellEdge.map((sum, i) => (cellCount[i] ? sum / cellCount[i] : 0))
  const mean = cells.reduce((a, b) => a + b, 0) / cells.length
  const variance = cells.reduce((a, b) => a + (b - mean) ** 2, 0) / cells.length
  const spread = mean > 0 ? Math.sqrt(variance) / mean : 0
  const weakestCell = Math.min(...cells) / (mean || 1)

  const scorePart = (value, good, bad) => {
    const t = Math.max(0, Math.min(1, (value - bad) / (good - bad)))
    return Math.round(t * 100)
  }

  const parts = {
    detail: scorePart(edgeDensity, 18, 3),
    contrast: scorePart(dynamicRange, 120, 20),
    spread: scorePart(spread, 0.55, 0.1),
    coverage: scorePart(weakestCell, 0.55, 0.05),
    resolution: scorePart(Math.min(source?.width || info.width, source?.height || info.height), 640, 240),
  }

  const weights = {detail: 0.3, contrast: 0.2, spread: 0.2, coverage: 0.2, resolution: 0.1}
  const score = Math.round(
    Object.entries(parts).reduce((acc, [key, value]) => acc + value * weights[key], 0)
  )

  const advice = []
  if (parts.detail < 50) advice.push('Мало деталей: распознавание будет неустойчивым. Выберите фото с текстурой.')
  if (parts.contrast < 50) advice.push('Низкий контраст: избегайте тусклых и однотонных фотографий.')
  if (parts.spread < 50) advice.push('Детали собраны в одном месте: распознавание лучше при равномерной текстуре.')
  if (parts.coverage < 50) advice.push('Часть фото почти пустая: движок может терять кадр.')
  if (parts.resolution < 50) advice.push('Низкое разрешение исходника.')
  if (!advice.length) advice.push('Изображение подходит для отслеживания.')

  return {
    score,
    parts,
    metrics: {
      edgeDensity: Number(edgeDensity.toFixed(2)),
      dynamicRange,
      detailSpread: Number(spread.toFixed(3)),
      weakestCellRatio: Number(weakestCell.toFixed(3)),
      sampleWidth: info.width,
      sampleHeight: info.height,
    },
    advice,
    note: 'Эвристическая оценка V-Portal. Движок 8th Wall не предоставляет API оценки пригодности изображения.',
  }
}
