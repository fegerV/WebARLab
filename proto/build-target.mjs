// Prototype: build one 8th Wall image target from a photo with the official
// @8thwall/image-target-cli code, using a full-image crop (no 3:4 default crop).
import sharp from 'sharp'
import {applyCrop} from '@8thwall/image-target-cli/src/apply.js'

const [src, outDir, name] = process.argv.slice(2)
if (!src || !outDir || !name) {
  console.error('usage: node build-target.mjs <image> <outDir> <name>')
  process.exit(1)
}

const image = sharp(src)
const meta = await image.metadata()
const width = meta.width
const height = meta.height

const geometry = {
  left: 0,
  top: 0,
  width,
  height,
  isRotated: false,
  originalWidth: width,
  originalHeight: height,
}

const {dataPath} = await applyCrop(image, {type: 'PLANAR', geometry}, outDir, name, true)
console.log('target written:', dataPath)
console.log(JSON.stringify(geometry))
