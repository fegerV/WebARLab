// Runs inside the Docker image: checks FFmpeg, admin login and project creation.
// Uses only what the image already has (node + sharp from server/node_modules).
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import sharp from 'sharp'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3000'
const VIDEO_PATH = process.env.VIDEO_PATH || '/tmp/test.mp4'
const USERNAME = process.env.ADMIN_USERNAME || 'admin'
const PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password-1'
const TARGET_PATH = '/tmp/container-target.png'

let failed = 0
function check(name, ok, detail = '') {
  if (ok) {
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    console.log(`FAIL ${name}${detail ? ` :: ${detail}` : ''}`)
  }
}

// A textured image: the tracking compiler needs enough corners and contrast.
function targetSvg() {
  const W = 720
  const H = 960
  const parts = [`<rect width="${W}" height="${H}" fill="#161616"/>`]
  const colors = ['#e63946', '#f1faee', '#a8dadc', '#457b9d', '#ffb703', '#8ecae6', '#2a9d8f', '#9b5de5', '#00bbf9', '#fee440']
  for (let i = 0; i < 12; i++) {
    parts.push(`<rect x="${(i * W) / 12}" y="0" width="${W / 12}" height="170" fill="${colors[i % colors.length]}"/>`)
  }
  const checker = (x0, y0, size, cell, a, b) => {
    for (let y = 0; y < size; y += cell) {
      for (let x = 0; x < size; x += cell) {
        const on = ((x / cell) + (y / cell)) % 2 === 0
        parts.push(`<rect x="${x0 + x}" y="${y0 + y}" width="${cell}" height="${cell}" fill="${on ? a : b}"/>`)
      }
    }
  }
  checker(40, 210, 200, 20, '#f8f9fa', '#111111')
  checker(420, 250, 240, 30, '#ffd60a', '#003566')
  checker(120, 620, 140, 14, '#00b4d8', '#7b2cbf')
  for (let r = 140; r > 10; r -= 24) {
    parts.push(`<circle cx="540" cy="560" r="${r}" fill="none" stroke="${colors[r % colors.length]}" stroke-width="10"/>`)
  }
  for (let i = 0; i < 24; i++) {
    const x = 20 + ((i * 137) % 640)
    const y = 430 + ((i * 89) % 380)
    parts.push(`<rect x="${x}" y="${y}" width="60" height="40" fill="${colors[(i * 3) % colors.length]}" stroke="#0b0b0b" stroke-width="3" transform="rotate(${(i % 7) * 8 - 24} ${x} ${y})"/>`)
  }
  parts.push(`<rect x="12" y="12" width="${W - 24}" height="${H - 24}" fill="none" stroke="#ffffff" stroke-width="8"/>`)
  parts.push(`<rect x="12" y="${H - 70}" width="${W - 24}" height="46" fill="#00a800"/>`)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${parts.join('')}</svg>`
}

function cookieFrom(response) {
  return (response.headers.get('set-cookie') || '').split(';')[0]
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function main() {
  // ---- ffmpeg and ffprobe inside the image --------------------------------
  for (const tool of ['ffmpeg', 'ffprobe']) {
    try {
      const out = execFileSync(tool, ['-version'], {encoding: 'utf8'}).split('\n')[0]
      check(`${tool} доступен в контейнере`, out.includes(tool), out)
    } catch (error) {
      check(`${tool} доступен в контейнере`, false, String(error?.message || error))
    }
  }

  // ---- health and admin login ---------------------------------------------
  const health = await fetch(`${BASE}/api/health`)
  check('GET /api/health -> 200', health.ok, `status=${health.status}`)

  const badLogin = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({username: USERNAME, password: 'wrong-password-1'}),
  })
  check('неверный пароль -> 401', badLogin.status === 401, `status=${badLogin.status}`)

  const loginResponse = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({username: USERNAME, password: PASSWORD}),
  })
  const cookie = cookieFrom(loginResponse)
  check('вход в админку -> 200 и cookie', loginResponse.ok && cookie.includes('='), `status=${loginResponse.status}`)
  if (!loginResponse.ok) {
    console.log(`\nИтого: ${failed} FAIL`)
    process.exit(1)
  }

  const me = await fetch(`${BASE}/api/auth/me`, {headers: {cookie}})
  check('GET /api/auth/me -> 200', me.status === 200, `status=${me.status}`)

  // ---- engine files shipped in the image ----------------------------------
  for (const file of [
    '/external/xr.js',
    '/external/xr-tracking.js',
    '/external/mindar/mindar-image.prod.js',
    '/external/mindar/mindar-image-three.prod.js',
  ]) {
    const response = await fetch(`${BASE}${file}`)
    check(`GET ${file} -> 200`, response.status === 200, `status=${response.status}`)
  }

  const enginesResponse = await fetch(`${BASE}/api/engines`)
  const enginesBody = await enginesResponse.json().catch(() => ({}))
  const engineIds = (enginesBody.engines || []).map((engine) => `${engine.id}:${engine.status}`).join(',')
  check(
    'GET /api/engines -> 3 движка (8thwall-oss, mindar, opencv-wasm)',
    enginesResponse.ok &&
      ['8thwall-oss', 'mindar', 'opencv-wasm'].every((id) => (enginesBody.engines || []).some((engine) => engine.id === id)),
    `status=${enginesResponse.status} engines=${engineIds}`
  )

  // ---- create a project ----------------------------------------------------
  await sharp(Buffer.from(targetSvg())).png().toFile(TARGET_PATH)
  const form = new FormData()
  form.append('title', 'Container check project')
  form.append('image', new Blob([fs.readFileSync(TARGET_PATH)], {type: 'image/png'}), 'target.png')
  form.append('video', new Blob([fs.readFileSync(VIDEO_PATH)], {type: 'video/mp4'}), 'test.mp4')
  const created = await fetch(`${BASE}/api/projects`, {method: 'POST', headers: {cookie}, body: form})
  const createdBody = await created.json().catch(() => ({}))
  check('создание проекта -> 201', created.status === 201, `status=${created.status} ${JSON.stringify(createdBody).slice(0, 200)}`)
  if (created.status !== 201) {
    console.log(`\nИтого: ${failed} FAIL`)
    process.exit(1)
  }

  const id = createdBody.project.id
  let project = createdBody.project
  const deadline = Date.now() + 180000
  while (Date.now() < deadline) {
    const response = await fetch(`${BASE}/api/projects/${id}`, {headers: {cookie}})
    if (response.ok) {
      project = (await response.json()).project
      if (project.status !== 'compiling') break
    }
    await sleep(500)
  }
  check('проект собран (status=ready)', project.status === 'ready', `status=${project.status} error=${project.error || ''}`)
  check('оценка изображения > 0', Number(project.quality?.score) > 0, `score=${project.quality?.score}`)
  check(
    'видео обработано FFmpeg (ширина, длительность, без предупреждений)',
    Number(project.video?.width) > 0 && Number(project.video?.duration) > 0 && !project.video?.warning,
    `video=${project.video?.width}x${project.video?.height} warning=${project.video?.warning || 'нет'}`
  )

  // ---- public AR endpoints -------------------------------------------------
  const ar = await fetch(`${BASE}/api/ar/${project.code}`)
  const arBody = await ar.json().catch(() => ({}))
  check('GET /api/ar/:code -> 200', ar.status === 200, `status=${ar.status}`)
  check('движок отдаётся с того же адреса', String(arBody?.engine?.scriptUrl || '').startsWith(BASE), `script=${arBody?.engine?.scriptUrl}`)

  const target = await fetch(`${BASE}/api/ar/${project.code}/target`)
  const targetBody = await target.json().catch(() => ({}))
  check('Image Target готов', target.status === 200 && Boolean(targetBody?.resources?.luminanceImage), `luminance=${targetBody?.resources?.luminanceImage}`)

  const videoRange = await fetch(`${BASE}/api/ar/${project.code}/video`, {headers: {Range: 'bytes=0-99'}})
  check('GET /api/ar/:code/video -> 206 Range', videoRange.status === 206, `status=${videoRange.status}`)

  console.log(failed === 0 ? '\nИтого: все проверки прошли' : `\nИтого: ${failed} FAIL`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  console.log(`FAIL container check crashed :: ${error?.stack || error}`)
  process.exit(1)
})
