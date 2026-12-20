// Generates deterministic test fixtures: a textured target image (PNG) and
// a Y4M fake-camera stream (I420) that shows this image in the centre.
import fs from 'node:fs'
import sharp from 'sharp'

export const TARGET_WIDTH = 720
export const TARGET_HEIGHT = 960
export const CAMERA_WIDTH = 1280
export const CAMERA_HEIGHT = 720

// Small linear congruential generator: same image on every run.
function makeRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function buildTargetSvg() {
  const rand = makeRandom(20261220)
  const W = TARGET_WIDTH
  const H = TARGET_HEIGHT
  const palette = [
    '#e63946', '#f1faee', '#a8dadc', '#457b9d', '#1d3557',
    '#ffb703', '#fb8500', '#8ecae6', '#219ebc', '#023047',
    '#e76f51', '#2a9d8f', '#e9c46a', '#264653', '#9b5de5',
    '#f15bb5', '#00bbf9', '#00f5d4', '#fee440',
  ]
  const parts = []
  parts.push(`<rect width="${W}" height="${H}" fill="#161616"/>`)

  // Vertical colour bands.
  for (let i = 0; i < 12; i++) {
    const color = palette[i % palette.length]
    const x = (i * W) / 12
    parts.push(`<rect x="${x.toFixed(1)}" y="0" width="${(W / 12).toFixed(1)}" height="${H * 0.18}" fill="${color}"/>`)
  }

  // Checkerboard patches at different scales.
  const check = (x0, y0, size, cell, a, b) => {
    for (let y = 0; y < size; y += cell) {
      for (let x = 0; x < size; x += cell) {
        const on = ((x / cell) + (y / cell)) % 2 === 0
        parts.push(`<rect x="${x0 + x}" y="${y0 + y}" width="${cell}" height="${cell}" fill="${on ? a : b}"/>`)
      }
    }
  }
  check(40, 210, 180, 20, '#f8f9fa', '#111111')
  check(420, 240, 240, 30, '#ffd60a', '#003566')
  check(120, 620, 120, 12, '#00b4d8', '#7b2cbf')

  // Concentric rings.
  for (let r = 140; r > 8; r -= 22) {
    const color = palette[Math.floor(rand() * palette.length)]
    parts.push(`<circle cx="540" cy="560" r="${r}" fill="none" stroke="${color}" stroke-width="10"/>`)
  }

  // Random rectangles and circles.
  for (let i = 0; i < 46; i++) {
    const x = rand() * W
    const y = 180 + rand() * (H - 200)
    const w = 16 + rand() * 130
    const h = 16 + rand() * 100
    const color = palette[Math.floor(rand() * palette.length)]
    const rot = (rand() * 60 - 30).toFixed(1)
    parts.push(
      `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="${color}" fill-opacity="0.85" stroke="#0b0b0b" stroke-width="3" transform="rotate(${rot} ${x.toFixed(1)} ${y.toFixed(1)})"/>`
    )
  }
  for (let i = 0; i < 40; i++) {
    const cx = rand() * W
    const cy = 160 + rand() * (H - 200)
    const r = 6 + rand() * 34
    const color = palette[Math.floor(rand() * palette.length)]
    parts.push(
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${color}" stroke="#ffffff" stroke-width="2"/>`
    )
  }

  // Diagonal lines.
  for (let i = 0; i < 26; i++) {
    const x1 = rand() * W
    const y1 = rand() * H
    const x2 = rand() * W
    const y2 = rand() * H
    const color = palette[Math.floor(rand() * palette.length)]
    parts.push(
      `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="${(2 + rand() * 6).toFixed(1)}"/>`
    )
  }

  // Border frame with corner markers.
  parts.push(`<rect x="12" y="12" width="${W - 24}" height="${H - 24}" fill="none" stroke="#ffffff" stroke-width="8"/>`)
  parts.push(`<rect x="12" y="${H - 70}" width="${W - 24}" height="46" fill="#00a800"/>`)

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${parts.join('')}</svg>`
}

export async function createTargetImage(file) {
  const svg = buildTargetSvg()
  await sharp(Buffer.from(svg)).png().toFile(file)
  return file
}

// Builds a Y4M (I420) stream that shows the target image on a neutral background.
export function createY4m(imagePath, outPath, {frames = 90} = {}) {
  return sharp(imagePath)
    .resize({height: Math.round((CAMERA_HEIGHT * 0.86)), fit: 'inside'})
    .png()
    .toBuffer()
    .then(async (photo) => {
      const W = CAMERA_WIDTH
      const H = CAMERA_HEIGHT
      const base = sharp({
        create: {width: W, height: H, channels: 3, background: {r: 38, g: 38, b: 38}},
      }).composite([{input: photo, gravity: 'center'}])
      const {data: rgb} = await base.removeAlpha().raw().toBuffer({resolveWithObject: true})

      const y = Buffer.alloc(W * H)
      const u = Buffer.alloc((W / 2) * (H / 2))
      const v = Buffer.alloc((W / 2) * (H / 2))
      for (let j = 0; j < H; j++) {
        for (let i = 0; i < W; i++) {
          const p = (j * W + i) * 3
          const r = rgb[p]
          const g = rgb[p + 1]
          const b = rgb[p + 2]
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
      const fd = fs.openSync(outPath, 'w')
      fs.writeSync(fd, header)
      for (let i = 0; i < frames; i++) fs.writeSync(fd, frame)
      fs.closeSync(fd)
      return outPath
    })
}
