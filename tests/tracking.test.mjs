// Tracking test: real app player in headless Chrome with a fake camera.
// The fake camera shows the target image; the test waits for "Портрет найден".
import fsp from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {launchChrome, findChrome} from './lib/cdp.mjs'
import {prepareProject} from './lib/client.mjs'
import {createReporter, delay} from './lib/report.mjs'
import {startTestServer} from './lib/server.mjs'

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

    const pageUrl = `${ctx.base}/ar/${ctx.project.code}`
    await chrome.navigate(pageUrl)

    // Wait for the player start screen with the start button.
    const buttonDeadline = Date.now() + 20000
    let startButtonReady = false
    let pageError = ''
    while (Date.now() < buttonDeadline) {
      const state = await chrome.evaluate(`(() => {
        const button = [...document.querySelectorAll('button')].find((b) => /Оживить портрет/.test(b.textContent || ''))
        const alert = document.querySelector('.alert')
        return {button: Boolean(button), alert: alert ? alert.textContent.trim() : ''}
      })()`)
      if (state.alert) pageError = state.alert
      if (state.button) {
        startButtonReady = true
        break
      }
      await delay(250)
    }
    if (!report.check('страница /ar/:code загрузила конфиг', startButtonReady, pageError)) {
      await chrome.screenshot(path.join(ctx.dir, 'tracking-failure.png'))
      return report
    }

    // Click "Оживить портрет" inside the page.
    await chrome.evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((b) => /Оживить портрет/.test(b.textContent || ''))
      button.click()
      return true
    })()`)

    const startedAt = Date.now()
    const deadline = startedAt + 60000
    let snapshot = null
    let found = false
    let failedEarly = ''
    while (Date.now() < deadline) {
      await delay(400)
      snapshot = await chrome.evaluate(`(() => {
        const pill = document.querySelector('.status-pill')
        const error = document.querySelector('.player-error')
        const video = document.querySelector('video')
        return {
          status: pill ? pill.textContent.trim() : '',
          ok: Boolean(pill && pill.classList.contains('ok')),
          error: error ? error.textContent.trim() : '',
          canvas: Boolean(document.getElementById('vportal-canvas')),
          xr: Boolean(window.XR8),
          video: video ? {ready: video.readyState, paused: video.paused, time: Number(video.currentTime.toFixed(2)), w: video.videoWidth, h: video.videoHeight} : null,
        }
      })()`)
      if (snapshot.error) {
        failedEarly = snapshot.error
        break
      }
      if (snapshot.ok && /Портрет найден/.test(snapshot.status)) {
        found = true
        break
      }
    }
    const foundSeconds = ((Date.now() - startedAt) / 1000).toFixed(1)

    // The engine can report the target before the first video frames are decoded.
    const videoDeadline = Date.now() + 10000
    let videoState = null
    while (Date.now() < videoDeadline) {
      videoState = await chrome.evaluate(`(() => {
        const video = document.querySelector('video')
        if (!video) return null
        return {
          ready: video.readyState,
          network: video.networkState,
          paused: video.paused,
          time: Number(video.currentTime.toFixed(2)),
          w: video.videoWidth,
          h: video.videoHeight,
          error: video.error ? video.error.message || ('code ' + video.error.code) : null,
        }
      })()`)
      if (videoState && videoState.ready >= 2 && videoState.paused === false && videoState.time > 0) break
      await delay(400)
    }

    const localRequests = chrome.events.requests.filter((url) => /^https?:\/\//.test(url))
    const externalRequests = localRequests.filter((url) => !url.startsWith(ctx.base))
    const engineLoaded = localRequests.some((url) => url.startsWith(`${ctx.base}/external/xr.js`))

    report.check('движок 8th Wall загружен с локального сервера', Boolean(snapshot?.xr) && engineLoaded, `engineRequests=${localRequests.length}`)
    report.check('AR-холст создан', Boolean(snapshot?.canvas))
    report.check('камера запущена (fake device)', !failedEarly && Boolean(snapshot?.status), failedEarly || `status="${snapshot?.status || ''}"`)
    report.check('портрет найден (target found)', found, found ? `за ${foundSeconds} с` : failedEarly || `status="${snapshot?.status || ''}"`)
    report.check(
      'видео воспроизводится',
      Boolean(videoState) && videoState.ready >= 2 && videoState.paused === false && videoState.time > 0,
      JSON.stringify(videoState)
    )
    report.check('нет внешних сетевых запросов', externalRequests.length === 0, externalRequests.slice(0, 3).join(', '))

    if (!found || !videoState || failedEarly) {
      const shot = await chrome.screenshot(path.join(ctx.dir, 'tracking-failure.png'))
      const tail = chrome.events.console.slice(-8).join(' | ')
      report.fail('диагностика трекинга', `снимок: ${shot}; консоль: ${tail}`)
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
