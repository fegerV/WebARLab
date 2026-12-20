// Runs in a separate process so image decoding and target generation never block
// the API process. Reads a JSON job from argv, writes JSON lines to stdout.
import sharp from 'sharp'
import {getDefaultCrop} from '@8thwall/image-target-cli/src/crop.js'
import {applyCrop} from '@8thwall/image-target-cli/src/apply.js'
import {assessImage} from './quality.js'

const MIN_WIDTH = 480
const MIN_HEIGHT = 640
const MAX_SIDE = 4096

const emit = (payload) => process.stdout.write(`${JSON.stringify(payload)}\n`)

async function run() {
  const job = JSON.parse(process.argv[2])
  const {imagePath, outDir, name, dataDir, fullCrop} = job

  emit({type: 'progress', progress: 45, stage: 'Оценка изображения'})
  const normalized = await normalize(imagePath, dataDir)
  const quality = await assessImage(normalized.path, {width: normalized.width, height: normalized.height})

  emit({type: 'progress', progress: 70, stage: 'Компиляция Image Target'})

  const image = sharp(normalized.path)
  const metadata = await image.metadata()
  const geometry = fullCrop
    ? {
      left: 0,
      top: 0,
      width: metadata.width,
      height: metadata.height,
      isRotated: false,
      originalWidth: metadata.width,
      originalHeight: metadata.height,
    }
    : getDefaultCrop(metadata, metadata.width >= metadata.height)

  const result = await applyCrop(image, {type: 'PLANAR', geometry}, outDir, name, true)

  emit({type: 'progress', progress: 90, stage: 'Запись файлов'})
  emit({
    type: 'done',
    targetJson: result.dataPath,
    name,
    width: normalized.width,
    height: normalized.height,
    crop: geometry,
    quality,
  })
}

// Rotate by EXIF, scale so the crop meets the engine minimums, cap the long side.
async function normalize(imagePath, dataDir) {
  const meta = await sharp(imagePath).rotate().metadata()
  const {width, height} = meta
  const scale = Math.max(1, MIN_WIDTH / width, MIN_HEIGHT / height)
  const capped = Math.min(scale, MAX_SIDE / Math.max(width, height))
  const outWidth = Math.round(width * capped)
  const outHeight = Math.round(height * capped)
  const outPath = `${dataDir}/normalized-${process.pid}.jpg`
  await sharp(imagePath)
    .rotate()
    .resize({width: outWidth, height: outHeight, fit: 'fill'})
    .jpeg({quality: 92, chromaSubsampling: '4:4:4'})
    .toFile(outPath)
  return {path: outPath, width: outWidth, height: outHeight}
}

run().catch((error) => {
  emit({type: 'error', message: error?.message || String(error)})
  process.exit(1)
})
