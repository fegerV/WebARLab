// API tests: auth, validation, projects, media, QR codes, public AR endpoints.
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {cookieFrom, login, uploadProject, waitProject} from './lib/client.mjs'
import {createReporter, delay} from './lib/report.mjs'
import {fixtureVideo, startTestServer} from './lib/server.mjs'

export async function runApiTests(base, ctx, report = createReporter('api')) {
  const {cookie, project, imagePath} = ctx
  const json = async (url, init) => {
    const response = await fetch(`${base}${url}`, init)
    let data = null
    try {
      data = await response.json()
    } catch {
      // Not JSON.
    }
    return {response, data}
  }

  // ---- health and auth ----------------------------------------------------
  {
    const {response, data} = await json('/api/health')
    report.check('GET /api/health -> 200 {ok:true}', response.status === 200 && data?.ok === true, `status=${response.status}`)
  }
  {
    const {response, data} = await json('/api/admin/status')
    report.check('GET /api/admin/status -> hasAdmin', response.status === 200 && data?.hasAdmin === true)
  }
  {
    const response = await fetch(`${base}/api/projects`)
    report.check('GET /api/projects без входа -> 401', response.status === 401, `status=${response.status}`)
  }
  {
    const {response} = await json('/api/auth/login', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({username: 'admin', password: 'wrong-password-123'}),
    })
    report.check('POST /api/auth/login неверный пароль -> 401', response.status === 401, `status=${response.status}`)
  }
  {
    const response = await fetch(`${base}/api/auth/me`, {headers: {cookie}})
    const data = await response.json()
    report.check('GET /api/auth/me -> admin', response.status === 200 && data?.username === 'admin')
  }
  {
    const tempCookie = await login(base)
    const logout = await fetch(`${base}/api/auth/logout`, {method: 'POST', headers: {cookie: tempCookie}})
    const me = await fetch(`${base}/api/auth/me`, {headers: {cookie: tempCookie}})
    report.check('POST /api/auth/logout закрывает сессию', logout.status === 200 && me.status === 401, `logout=${logout.status} me=${me.status}`)
  }

  // ---- static files and 404 -----------------------------------------------
  {
    const response = await fetch(`${base}/`)
    const text = await response.text()
    report.check('GET / -> HTML интерфейса', response.status === 200 && /<div id="app"/.test(text))
  }
  {
    const response = await fetch(`${base}/ar/somecode1234`)
    report.check('SPA-маршрут /ar/:code -> 200 HTML', response.status === 200 && (response.headers.get('content-type') || '').includes('text/html'))
  }
  {
    const engine = await fetch(`${base}/external/xr.js`)
    const slam = await fetch(`${base}/external/xr-tracking.js`)
    report.check('файлы движка /external/xr.js и xr-tracking.js отдаются локально', engine.status === 200 && slam.status === 200)
  }
  {
    const {response, data} = await json('/api/unknown', {headers: {cookie}})
    report.check('GET /api/unknown -> 404 JSON', response.status === 404 && typeof data?.message === 'string', `status=${response.status}`)
  }
  {
    const {response} = await json('/api/projects/999999', {headers: {cookie}})
    report.check('GET /api/projects/999999 -> 404', response.status === 404)
  }

  // ---- upload validation --------------------------------------------------
  {
    const form = new FormData()
    form.append('title', 'no image')
    form.append('video', new Blob([await fsp.readFile(fixtureVideo)], {type: 'video/mp4'}), 'test.mp4')
    const response = await fetch(`${base}/api/projects`, {method: 'POST', headers: {cookie}, body: form})
    report.check('загрузка без фото -> 400', response.status === 400, `status=${response.status}`)
  }
  {
    const form = new FormData()
    form.append('image', new Blob([await fsp.readFile(imagePath)], {type: 'image/png'}), 'target.png')
    form.append('video', new Blob([Buffer.from('not a video file at all')], {type: 'video/mp4'}), 'fake.mp4')
    const response = await fetch(`${base}/api/projects`, {method: 'POST', headers: {cookie}, body: form})
    const data = await response.json().catch(() => ({}))
    report.check('загрузка не-MP4/MOV видео -> 400', response.status === 400 && /MP4/.test(data?.message || ''), data?.message)
  }

  // ---- project, media and QR ----------------------------------------------
  {
    const {response, data} = await json(`/api/projects/${project.id}`, {headers: {cookie}})
    const p = data?.project
    report.check(
      'проект готов: статус, оценка изображения, параметры видео',
      response.status === 200 && p?.status === 'ready' && p?.quality?.score > 0 && p?.video?.width > 0 && p?.video?.duration > 0,
      `score=${p?.quality?.score} video=${p?.video?.width}x${p?.video?.height}`
    )
  }
  {
    const list = await json('/api/projects', {headers: {cookie}})
    report.check('GET /api/projects содержит проект', list.response.status === 200 && list.data?.projects?.some((p) => p.id === project.id))
  }
  {
    const image = await fetch(`${base}/api/projects/${project.id}/image`, {headers: {cookie}})
    report.check('GET /api/projects/:id/image -> изображение', image.status === 200 && (image.headers.get('content-type') || '').startsWith('image/'))
  }
  {
    const video = await fetch(`${base}/api/projects/${project.id}/video`, {headers: {cookie, Range: 'bytes=0-99'}})
    report.check(
      'GET /api/projects/:id/video -> 206 Range',
      video.status === 206 && (video.headers.get('content-type') || '').includes('video/mp4') && /^bytes 0-99\//.test(video.headers.get('content-range') || ''),
      `status=${video.status} range=${video.headers.get('content-range')}`
    )
  }
  {
    const png = await fetch(`${base}/api/projects/${project.id}/qr.png?size=256`, {headers: {cookie}})
    const svg = await fetch(`${base}/api/projects/${project.id}/qr.svg`, {headers: {cookie}})
    report.check(
      'QR-коды PNG и SVG',
      png.status === 200 && png.headers.get('content-type') === 'image/png' && svg.status === 200 && (svg.headers.get('content-type') || '').includes('image/svg+xml')
    )
  }

  // ---- public AR endpoints -------------------------------------------------
  const code = project.code
  {
    const {response, data} = await json(`/api/ar/${code}`)
    const engine = data?.engine
    const runtimeDir = `${base}/external/`
    const targetName = data?.project?.targetName
    const targetJsonUrl = `/api/ar/${code}/target`
    const targetImageUrl = `/api/ar/${code}/target-image`
    const videoUrl = `/api/ar/${code}/video`
    const engineOk =
      engine?.name === '8th Wall (open source, MIT)' &&
      engine?.version === '0.1.0' &&
      engine?.license === 'MIT' &&
      engine?.trackingMode === 'pose' &&
      engine?.scriptUrl === `${base}/external/xr.js` &&
      engine?.chunks?.slam === `${base}/external/xr-tracking.js` &&
      engine?.runtimeDir === runtimeDir &&
      engine?.capabilities?.imageTargets === true &&
      engine?.capabilities?.slam === false &&
      engine?.capabilities?.cameraInfo === false &&
      engine?.capabilities?.frameLatency === false
    const engineIdOk = engine?.id === undefined || engine?.id === '8thwall-oss'
    // Accept both engine.id=undefined (current server) and engine.id='8thwall-oss'
    // while keeping the rest of the public AR config check strict.
    const ok =
      response.status === 200 &&
      engineOk &&
      engineIdOk &&
      data?.project?.code === code &&
      data?.target?.jsonUrl === targetJsonUrl &&
      data?.target?.imageUrl === targetImageUrl &&
      data?.target?.name === targetName &&
      data?.video?.url === videoUrl
    report.check('GET /api/ar/:code -> конфиг движка, цели и видео', ok, ok
      ? `code=${data?.project?.code} engine.id=${engine?.id ?? '<missing>'} target.name=${data?.target?.name} video.url=${data?.video?.url}`
      : [
        `status=${response.status}`,
        `engine.id=${engine?.id}`,
        `engine.name=${engine?.name}`,
        `engine.version=${engine?.version}`,
        `engine.license=${engine?.license}`,
        `engine.trackingMode=${engine?.trackingMode}`,
        `engine.scriptUrl=${engine?.scriptUrl}`,
        `engine.chunks.slam=${engine?.chunks?.slam}`,
        `engine.runtimeDir=${engine?.runtimeDir} (expected ${runtimeDir})`,
        `engine.capabilities.imageTargets=${engine?.capabilities?.imageTargets}`,
        `engine.capabilities.slam=${engine?.capabilities?.slam}`,
        `engine.capabilities.cameraInfo=${engine?.capabilities?.cameraInfo}`,
        `engine.capabilities.frameLatency=${engine?.capabilities?.frameLatency}`,
        `project.code=${data?.project?.code}`,
        `target.name=${data?.target?.name}`,
        `target.jsonUrl=${data?.target?.jsonUrl}`,
        `target.imageUrl=${data?.target?.imageUrl}`,
        `video.url=${data?.video?.url}`,
      ].join('; '))
  }
  {
    const {response, data} = await json(`/api/ar/${code}/target`)
    const image = await fetch(`${base}/api/ar/${code}/target-image`)
    report.check(
      'Image Target: JSON с ресурсами и изображение цели',
      response.status === 200 && Boolean(data?.resources?.luminanceImage) && (data?.imagePath || '').endsWith(`/api/ar/${code}/target-image`) && image.status === 200,
      `luminance=${data?.resources?.luminanceImage}`
    )
  }
  {
    const image = await fetch(`${base}/api/ar/${code}/image`)
    report.check('GET /api/ar/:code/image -> 200', image.status === 200)
  }
  {
    const range = await fetch(`${base}/api/ar/${code}/video`, {headers: {Range: 'bytes=0-99'}})
    const full = await fetch(`${base}/api/ar/${code}/video`)
    report.check(
      'GET /api/ar/:code/video -> 200 и 206 Range',
      range.status === 206 && full.status === 200 && (full.headers.get('content-type') || '').includes('video/mp4'),
      `range=${range.status} full=${full.status}`
    )
  }
  {
    const before = (await json(`/api/projects/${project.id}`, {headers: {cookie}})).data.project.views
    const view = await fetch(`${base}/api/ar/${code}/view`, {method: 'POST'})
    const after = (await json(`/api/projects/${project.id}`, {headers: {cookie}})).data.project.views
    report.check('POST /api/ar/:code/view увеличивает счётчик', view.status === 200 && after === before + 1, `${before} -> ${after}`)
  }
  {
    const {response} = await json('/api/ar/nonexistent')
    report.check('GET /api/ar/unknown -> 404', response.status === 404)
  }

  // ---- edit, recompile, delete --------------------------------------------
  {
    const {response, data} = await json(`/api/projects/${project.id}`, {
      method: 'PATCH',
      headers: {cookie, 'content-type': 'application/json'},
      body: JSON.stringify({title: 'Automated test project (edited)', soundDefault: false}),
    })
    report.check(
      'PATCH /api/projects/:id сохраняет настройки',
      response.status === 200 && data?.project?.title === 'Automated test project (edited)' && data?.project?.soundDefault === false
    )
  }
  {
    const started = await json(`/api/projects/${project.id}/recompile`, {method: 'POST', headers: {cookie}})
    const again = await json(`/api/projects/${project.id}/recompile`, {method: 'POST', headers: {cookie}})
    const rebuilt = started.response.status === 202 ? await waitProject(base, cookie, project.id) : null
    report.check(
      'POST /api/projects/:id/recompile -> 202, повторный запуск -> 409, итог ready',
      started.response.status === 202 && again.response.status === 409 && rebuilt?.status === 'ready',
      `start=${started.response.status} again=${again.response.status} result=${rebuilt?.status}`
    )
    if (rebuilt?.status === 'ready') {
      Object.assign(project, rebuilt)
    }
  }
  {
    const created = await uploadProject(base, cookie, {imagePath, title: 'Temporary project'})
    const removed = await fetch(`${base}/api/projects/${created.id}`, {method: 'DELETE', headers: {cookie}})
    const after = await fetch(`${base}/api/projects/${created.id}`, {headers: {cookie}})
    report.check('DELETE /api/projects/:id удаляет проект', removed.status === 200 && after.status === 404)
  }
  {
    // Restore the title for readability in logs.
    await fetch(`${base}/api/projects/${project.id}`, {
      method: 'PATCH',
      headers: {cookie, 'content-type': 'application/json'},
      body: JSON.stringify({title: 'Automated test project'}),
    })
    await delay(50)
    const detail = await json(`/api/projects/${project.id}`, {headers: {cookie}})
    assert.equal(detail.response.status, 200)
  }

  return report
}

async function main() {
  const report = createReporter('api')
  let server
  try {
    server = await startTestServer()
    const {prepareProject} = await import('./lib/client.mjs')
    const ctx = await prepareProject(server.base)
    ctx.base = server.base
    await runApiTests(server.base, ctx, report)
    await fsp.rm(ctx.dir, {recursive: true, force: true}).catch(() => {})
  } catch (error) {
    report.fail('api suite', String(error?.stack || error))
  } finally {
    await server?.stop()
  }
  process.exitCode = report.summary() ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
