// Tracking tests: real app player in headless Chrome with a fake camera.
// The fake camera shows the target image; each engine is checked through the
// public player URL. Virtual-camera runs prove the integration works, they do
// not replace physical Android/iPhone trials.
import fsp from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {launchChrome, findChrome} from './lib/cdp.mjs'
import {login, prepareProject} from './lib/client.mjs'
import {createReporter, delay} from './lib/report.mjs'
import {DEFAULT_ADMIN_PASSWORD, startTestServer} from './lib/server.mjs'

async function waitForStartButton(chrome, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs
  let alert = ''
  while (Date.now() < deadline) {
    const state = await chrome.evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((b) => /Оживить портрет/.test(b.textContent || ''))
      const alert = document.querySelector('.alert')
      return {button: Boolean(button), alert: alert ? alert.textContent.trim() : ''}
    })()`)
    if (state.alert) alert = state.alert
    if (state.button) return {ready: true, alert}
    await delay(250)
  }
  return {ready: false, alert}
}

async function waitForFound(chrome, engineId, timeoutMs = 60000) {
  const startedAt = Date.now()
  const deadline = startedAt + timeoutMs
  let snapshot = null
  let failedEarly = ''
  while (Date.now() < deadline) {
    await delay(400)
    snapshot = await chrome.evaluate(`(() => {
      const pills = [...document.querySelectorAll('.status-pill')]
      const pill = pills[0] || null
      const error = document.querySelector('.player-error')
      const engine = ${JSON.stringify(engineId)}
      const info = {
        status: pill ? pill.textContent.trim() : '',
        ok: Boolean(pill && pill.classList.contains('ok')),
        pills: pills.map((p) => p.textContent.trim()),
        error: error ? error.textContent.trim() : '',
      }
      if (engine === '8thwall-oss') {
        info.canvas = Boolean(document.getElementById('vportal-canvas'))
        info.xr = Boolean(window.XR8)
      } else if (engine === 'mindar') {
        info.container = Boolean(document.querySelector('.vp-ar-container'))
        info.runtime = Boolean(window.MINDAR && window.MINDAR.IMAGE && window.MINDAR.IMAGE.MindARThree)
        info.canvas = Boolean(document.querySelector('.vp-ar-container canvas'))
        info.cameraVideo = Boolean(document.querySelector('.vp-ar-container video'))
      } else {
        info.overlay = Boolean(document.querySelector('canvas.vp-ar-overlay'))
        info.cameraVideo = Boolean(document.querySelector('video.vp-ar-camera'))
      }
      return info
    })()`)
    if (snapshot.error) {
      failedEarly = snapshot.error
      break
    }
    if (snapshot.ok && /Портрет найден/.test(snapshot.status)) {
      return {found: true, snapshot, failedEarly, foundSeconds: ((Date.now() - startedAt) / 1000).toFixed(1)}
    }
  }
  return {found: false, snapshot, failedEarly, foundSeconds: ((Date.now() - startedAt) / 1000).toFixed(1)}
}

async function waitForVideo(chrome, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  let state = null
  while (Date.now() < deadline) {
    state = await chrome.evaluate(`(() => {
      return [...document.querySelectorAll('video')].map((video) => ({
        className: video.className,
        ready: video.readyState,
        network: video.networkState,
        paused: video.paused,
        time: Number(video.currentTime.toFixed(2)),
        w: video.videoWidth,
        h: video.videoHeight,
        error: video.error ? video.error.message || ('code ' + video.error.code) : null,
      }))
    })()`)
    if (
      Array.isArray(state) &&
      state.some((video) => !/vp-center-video/.test(video.className)) &&
      state
        .filter((video) => !/vp-center-video/.test(video.className))
        .every((video) => video.ready >= 2 && video.paused === false && video.time > 0)
    ) {
      break
    }
    await delay(400)
  }
  return state
}

async function runPlayerEngineTest({ctx, chrome, report, engineId, label, url}) {
  const requestStart = chrome.events.requests.length
  await chrome.navigate(url)

  const start = await waitForStartButton(chrome)
  if (!report.check(`${label}: страница /ar/:code загрузила конфиг движка`, start.ready, start.alert)) {
    const shot = await chrome.screenshot(path.join(ctx.dir, `tracking-${engineId}-start-failure.png`))
    report.fail(`${label}: диагностика`, `снимок: ${shot}`)
    return
  }

  await chrome.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((b) => /Оживить портрет/.test(b.textContent || ''))
    button.click()
    return true
  })()`)

  const result = await waitForFound(chrome, engineId)
  const snapshot = result.snapshot || {}
  const videoStates = await waitForVideo(chrome)
  const requests = chrome.events.requests.slice(requestStart)
  const localRequests = requests.filter((requestUrl) => /^https?:\/\//.test(requestUrl))
  const externalRequests = localRequests.filter((requestUrl) => !requestUrl.startsWith(ctx.base))

  report.check(
    `${label}: камера запущена, статус в HUD`,
    !result.failedEarly && Boolean(snapshot.status),
    result.failedEarly || `status="${snapshot.status || ''}"`
  )
  report.check(
    `${label}: портрет найден (target found)`,
    result.found,
    result.found ? `за ${result.foundSeconds} с` : result.failedEarly || `status="${snapshot.status || ''}"`
  )

  if (engineId === '8thwall-oss') {
    report.check(
      `${label}: движок 8th Wall загружен с локального сервера`,
      Boolean(snapshot.xr) && localRequests.some((requestUrl) => requestUrl.startsWith(`${ctx.base}/external/xr.js`)),
      `requests=${localRequests.length}`
    )
    report.check(`${label}: AR-холст создан`, Boolean(snapshot.canvas))
  } else if (engineId === 'mindar') {
    report.check(
      `${label}: runtime MindAR 1.2.5 загружен локально и MindARThree создан`,
      Boolean(snapshot.runtime) &&
        Boolean(snapshot.container) &&
        localRequests.some((requestUrl) => requestUrl.startsWith(`${ctx.base}/external/mindar/mindar-image-three.prod.js`)),
      `runtime=${Boolean(snapshot.runtime)} container=${Boolean(snapshot.container)}`
    )
    report.check(
      `${label}: камера и WebGL-холст MindAR созданы`,
      Boolean(snapshot.canvas) && Boolean(snapshot.cameraVideo)
    )
  } else {
    report.check(
      `${label}: WebGL-оверлей и видеокамера трекера созданы`,
      Boolean(snapshot.overlay) && Boolean(snapshot.cameraVideo)
    )
    report.check(
      `${label}: Web Worker трекера загружен с локального сервера`,
      localRequests.some((requestUrl) => /\/assets\/trackerWorker-[^/]+\.js$/.test(requestUrl)),
      localRequests.filter((requestUrl) => requestUrl.includes('trackerWorker')).join(', ')
    )
  }

  const activeVideos = Array.isArray(videoStates)
    ? videoStates.filter((video) => !/vp-center-video/.test(video.className))
    : []
  const playing =
    activeVideos.length > 0 &&
    activeVideos.every((video) => video.ready >= 2 && video.paused === false && video.time > 0)
  report.check(
    `${label}: видео воспроизводится`,
    playing,
    JSON.stringify(videoStates)
  )
  report.check(`${label}: нет внешних сетевых запросов`, externalRequests.length === 0, externalRequests.slice(0, 3).join(', '))

  if (!result.found || result.failedEarly || !playing) {
    const shot = await chrome.screenshot(path.join(ctx.dir, `tracking-${engineId}-failure.png`))
    const tail = chrome.events.console.slice(-8).join(' | ')
    report.fail(`${label}: диагностика`, `снимок: ${shot}; консоль: ${tail}`)
  }
}

async function getTarget(base, cookie, projectId, engineId) {
  const response = await fetch(`${base}/api/projects/${projectId}/targets`, {headers: {cookie}})
  if (!response.ok) return null
  const data = await response.json()
  return data?.targets?.find((target) => target.engineId === engineId) || null
}

// Compiles the MindAR .mind target through the real admin UI in the browser.
async function ensureMindTarget(ctx, chrome, report) {
  const cookie = ctx.cookie || (await login(ctx.base))
  const existing = await getTarget(ctx.base, cookie, ctx.project.id, 'mindar')
  if (existing?.status === 'ready') return true

  await chrome.navigate(`${ctx.base}/admin/login`)
  await delay(1500)
  const loginStatus = await chrome.evaluate(`(async () => {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({username: 'admin', password: ${JSON.stringify(DEFAULT_ADMIN_PASSWORD)}}),
    })
    return response.status
  })()`)
  if (loginStatus !== 200) {
    report.fail('MindAR: вход в админ-панель для сборки .mind', `login status=${loginStatus}`)
    return false
  }

  await chrome.navigate(`${ctx.base}/admin/projects/${ctx.project.id}`)
  const buttonDeadline = Date.now() + 20000
  let buttonReady = false
  while (Date.now() < buttonDeadline) {
    const state = await chrome.evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((b) => /Собрать \\.mind|Пересобрать \\.mind/.test(b.textContent || ''))
      return {button: Boolean(button), disabled: button ? button.disabled : true}
    })()`)
    if (state.button && !state.disabled) {
      buttonReady = true
      break
    }
    await delay(300)
  }
  if (!buttonReady) {
    const shot = await chrome.screenshot(path.join(ctx.dir, 'mindar-admin-failure.png'))
    report.fail('MindAR: кнопка сборки .mind в админ-панели', `снимок: ${shot}`)
    return false
  }

  await chrome.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((b) => /Собрать \\.mind|Пересобрать \\.mind/.test(b.textContent || ''))
    button.click()
    return true
  })()`)

  const deadline = Date.now() + 180000
  let last = null
  let pageAlert = ''
  while (Date.now() < deadline) {
    await delay(1000)
    last = await getTarget(ctx.base, cookie, ctx.project.id, 'mindar')
    pageAlert = await chrome.evaluate(`(() => {
      const alerts = [...document.querySelectorAll('.alert')].map((a) => a.textContent.trim()).filter(Boolean)
      return alerts.join(' | ')
    })()`).catch(() => '')
    if (last && last.status !== 'compiling') break
    if (pageAlert && /ошибка|не удалось|не найден|не завершил/i.test(pageAlert)) break
  }
  const ok = last?.status === 'ready'
  report.check(
    'MindAR: цель .mind скомпилирована локальным компилятором в браузере администратора',
    ok,
    last ? `status=${last.status} error=${last.error || ''}${pageAlert ? ` alert=${pageAlert}` : ''}` : 'нет данных о цели'
  )
  if (!ok) {
    const shot = await chrome.screenshot(path.join(ctx.dir, 'mindar-compile-failure.png'))
    report.fail('MindAR: диагностика компиляции', `снимок: ${shot}; консоль: ${chrome.events.console.slice(-6).join(' | ')}`)
  }
  return ok
}

export async function runTrackingTests(ctx, report = createReporter('tracking')) {
  const chromePath = findChrome()
  if (!chromePath) {
    report.skip('трекинг с подставной камерой', 'Chrome не найден, задайте CHROME_PATH')
    return report
  }

  let chrome
  try {
    chrome = await launchChrome(chromePath, {y4mPath: ctx.y4mPath})
    report.pass('Chrome запущен (headless + fake camera)', path.basename(chromePath))

    // 1. 8th Wall (control engine), default project engine, URL without ?engine.
    await runPlayerEngineTest({
      ctx,
      chrome,
      report,
      engineId: '8thwall-oss',
      label: '8th Wall',
      url: `${ctx.base}/ar/${ctx.project.code}`,
    })

    // 2. Experimental OpenCV-compatible homography tracker (target built on server).
    await runPlayerEngineTest({
      ctx,
      chrome,
      report,
      engineId: 'opencv-wasm',
      label: 'opencv-wasm (экспериментальный)',
      url: `${ctx.base}/ar/${ctx.project.code}?engine=opencv-wasm`,
    })

    // 3. MindAR: compile .mind in the admin browser, then test the player.
    const mindReady = await ensureMindTarget(ctx, chrome, report)
    if (mindReady) {
      await runPlayerEngineTest({
        ctx,
        chrome,
        report,
        engineId: 'mindar',
        label: 'MindAR 1.2.5',
        url: `${ctx.base}/ar/${ctx.project.code}?engine=mindar`,
      })
    } else {
      report.skip('MindAR 1.2.5: трекинг в плеере', 'цель .mind не собрана — плеер не запускался')
    }
  } catch (error) {
    report.fail('трекинг с подставной камерой', String(error?.stack || error))
  } finally {
    await chrome?.close()
  }
  return report
}

async function main() {
  const report = createReporter('tracking')
  let server
  try {
    server = await startTestServer()
    const ctx = await prepareProject(server.base)
    ctx.base = server.base
    await runTrackingTests(ctx, report)
    await fsp.rm(ctx.dir, {recursive: true, force: true}).catch(() => {})
  } catch (error) {
    report.fail('tracking suite', String(error?.stack || error))
  } finally {
    await server?.stop()
  }
  process.exitCode = report.summary() ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
