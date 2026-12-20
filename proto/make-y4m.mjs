// Build a Y4M (I420) fake-camera video from a still photo, for headless Chrome.
import sharp from 'sharp'
import fs from 'node:fs'

const src = process.argv[2]
const out = process.argv[3]
const frames = Number(process.argv[4] || 30)
const W = 1280
const H = 720

const photo = await sharp(src).resize({height: 620, fit: 'inside'}).toBuffer()

const base = sharp({
  create: {width: W, height: H, channels: 3, background: {r: 40, g: 40, b: 40}},
}).composite([{input: photo, gravity: 'center'}])

const {data: rgb} = await base.removeAlpha().raw().toBuffer({resolveWithObject: true})

// RGB -> YUV420 planar
const y = Buffer.alloc(W * H)
const u = Buffer.alloc((W / 2) * (H / 2))
const v = Buffer.alloc((W / 2) * (H / 2))
for (let j = 0; j < H; j++) {
  for (let i = 0; i < W; i++) {
    const p = (j * W + i) * 3
    const r = rgb[p], g = rgb[p + 1], b = rgb[p + 2]
    y[j * W + i] = Math.max(0, Math.min(255, Math.round(0.299 * r + 0.587 * g + 0.114 * b)))
    if (j % 2 === 0 && i % 2 === 0) {
      const q = (j / 2) * (W / 2) + i / 2
      u[q] = Math.max(0, Math.min(255, Math.round(-0.169 * r - 0.331 * g + 0.5 * b + 128)))
      v[q] = Math.max(0, Math.min(255, Math.round(0.5 * r - 0.419 * g - 0.081 * b + 128)))
    }
  }
}

const frame = Buffer.concat([Buffer.from('FRAME\n'), y, u, v])
const header = Buffer.from(`YUV4MPEG2 W${W} H${H} F30:1 Ip A1:1 C420jpeg\n`)
const fd = fs.openSync(out, 'w')
fs.writeSync(fd, header)
for (let i = 0; i < frames; i++) fs.writeSync(fd, frame)
fs.closeSync(fd)
console.log(`wrote ${out}: ${frames} frames ${W}x${H}`)
