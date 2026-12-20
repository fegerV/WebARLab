// Minimal Chrome DevTools Protocol driver: launches headless Chrome with a
// fake camera and lets a test click buttons and read the page state.
import {spawn, execFileSync} from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {freePort} from './server.mjs'

export function findChrome() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH
  const candidates = []
  if (process.platform === 'win32') {
    for (const root of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]) {
      if (root) candidates.push(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    }
    if (process.env.LOCALAPPDATA) {
      candidates.push(path.join(process.env.LOCALAPPDATA, 'Chromium', 'Application', 'chrome.exe'))
      candidates.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    candidates.push('/Applications/Chromium.app/Contents/MacOS/Chromium')
  } else {
    for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
      try {
        const found = execFileSync('which', [name], {encoding: 'utf8'}).trim()
        if (found) candidates.push(found)
      } catch {
        // Not installed.
      }
    }
  }
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || null
}

export async function launchChrome(chromePath, {y4mPath, width = 1280, height = 720} = {}) {
  const port = await freePort()
  const profileDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vportal-chrome-'))
  const args = [
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-extensions',
    '--disable-sync',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    `--window-size=${width},${height}`,
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
  ]
  if (y4mPath) args.push(`--use-file-for-fake-video-capture=${y4mPath}`)
  args.push('about:blank')

  let output = ''
  const child = spawn(chromePath, args, {stdio: ['ignore', 'pipe', 'pipe']})
  child.stdout.on('data', (chunk) => (output += chunk.toString()))
  child.stderr.on('data', (chunk) => (output += chunk.toString()))

  const deadline = Date.now() + 20000
  let version = null
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (response.ok) {
        version = await response.json()
        break
      }
    } catch {
      // Chrome is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  if (!version) {
    child.kill()
    await fsp.rm(profileDir, {recursive: true, force: true}).catch(() => {})
    throw new Error(`Chrome не запустился за 20 секунд.\n${output.slice(-1500)}`)
  }

  const created = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {method: 'PUT'})
  const page = await created.json()
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  let nextId = 0
  const pending = new Map()
  const events = {console: [], exceptions: [], requests: []}

  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      const {resolve, reject} = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) reject(new Error(message.error.message || JSON.stringify(message.error)))
      else resolve(message.result)
      return
    }
    if (message.method === 'Runtime.consoleAPICalled') {
      const text = (message.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
      events.console.push(`[${message.params.type}] ${text}`)
      if (events.console.length > 200) events.console.shift()
    } else if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails
      events.exceptions.push(`${details.text} ${details.exception?.description ?? ''}`.trim())
    } else if (message.method === 'Network.requestWillBeSent') {
      events.requests.push(message.params.request.url)
    } else if (message.method === 'Network.loadingFailed') {
      events.console.push(`[network] ${message.params.errorText}`)
    }
  })
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, {once: true})
    ws.addEventListener('error', () => reject(new Error('CDP WebSocket error')), {once: true})
  })

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++nextId
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`CDP timeout: ${method}`))
      }, 30000)
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      ws.send(JSON.stringify({id, method, params}))
    })

  await send('Runtime.enable')
  await send('Page.enable')
  await send('Network.enable')

  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true})
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    }
    return result.result?.value
  }

  const navigate = async (url) => {
    await send('Page.navigate', {url})
  }

  const screenshot = async (file) => {
    const shot = await send('Page.captureScreenshot', {format: 'png'})
    if (shot?.data) await fsp.writeFile(file, Buffer.from(shot.data, 'base64'))
    return file
  }

  const close = async () => {
    try {
      ws.close()
    } catch {
      // Ignore.
    }
    child.kill()
    const until = Date.now() + 4000
    while (child.exitCode === null && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (child.exitCode === null) child.kill('SIGKILL')
    await new Promise((resolve) => setTimeout(resolve, 300))
    // Chrome on Windows can keep profile files locked for a moment after exit.
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await fsp.rm(profileDir, {recursive: true, force: true})
        break
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 400))
      }
    }
  }

  return {send, evaluate, navigate, screenshot, close, events, version}
}
