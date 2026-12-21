// Runs in a separate process: extracts FAST+BRIEF features from the source
// image and writes target-features.json for the experimental planar tracker.
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import {detectAndDescribe, serializeKeypoints} from '../vision/features.js'

const MAX_SIDE = 480
const MAX_FEATURES = 450
const emit = (payload) => process.stdout.write(`${JSON.stringify(payload)}\n`)

async function run() {
  const job = JSON.parse(process.argv[2])
  const {imagePath, outDir, tmpDir} = job
  if (!imagePath || !outDir || !tmpDir) throw new Error('Некорректное задание компилятора')

  emit({type: 'progress', progress: 35, stage: 'Подготовка изображения'})
  const meta = await sharp(imagePath).rotate().metadata()
  if (!meta.width || !meta.height) throw new Error('Не удалось прочитать размеры изображения')
  const scale = Math.min(1, MAX_SIDE / Math.max(meta.width, meta.height))
  const width = Math.max(16, Math.round(meta.width * scale))
  const height = Math.max(16, Math.round(meta.height * scale))
  // Decode directly to raw grayscale. A PNG round-trip could silently return
  // 3-channel RGB data, which would corrupt the single-channel feature input.
  const {data, info} = await sharp(imagePath)
    .rotate()
    .resize({width, height, fit: 'fill'})
    .greyscale()
    .raw()
    .toBuffer({resolveWithObject: true})
  if (!info.width || !info.height) throw new Error('Не удалось подготовить изображение')
  const gray = new Uint8Array(info.width * info.height)
  const channels = info.channels || 1
  for (let i = 0; i < gray.length; i++) gray[i] = data[i * channels]

  emit({type: 'progress', progress: 55, stage: 'Поиск ключевых точек (FAST-9)'})
  const keypoints = detectAndDescribe(gray, info.width, info.height, {
    maxFeatures: MAX_FEATURES,
    threshold: 20,
    grid: 8,
  })
  if (keypoints.length < 40) {
    throw new Error(
      `Слишком мало ключевых точек (${keypoints.length}). Нужно изображение с выраженной текстурой.`
    )
  }

  emit({type: 'progress', progress: 85, stage: 'Сохранение описания признаков'})
  const artifact = {
    format: 'vportal-planar-features-v1',
    algorithm: 'FAST-9 + rotated BRIEF-256 + Hamming ratio test + RANSAC homography + LK flow',
    width: info.width,
    height: info.height,
    sourceWidth: meta.width,
    sourceHeight: meta.height,
    keypointCount: keypoints.length,
    keypoints: serializeKeypoints(keypoints),
  }
  const featuresPath = path.join(outDir, 'target-features.json')
  await fs.writeFile(featuresPath, JSON.stringify(artifact))
  emit({
    type: 'done',
    featuresJson: featuresPath,
    width: info.width,
    height: info.height,
    keypoints: keypoints.length,
  })
}

run().catch((error) => {
  emit({type: 'error', message: error?.message || String(error)})
  process.exit(1)
})
