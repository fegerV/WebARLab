// Minimal CDP driver: opens the prototype in an already-running Chrome and
// reads engine state, so image tracking can be verified without a real camera.
import fs from 'node:fs'

const port = process.env.CDP_PORT || 9222
const url = process.argv[2] || 'https://localhost:8443/'
const waitMs = Number(process.argv[3] || 20000)

const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json()

let targets = await list()
let page = targets.find((t) => t.type === 'page' && t.url.includes('localhost:8443'))
if (!page) {
  const created = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, {method: 'PUT'})
  page = await created.json()
}

const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const events = []

const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const msgId = ++id
    pending.set(msgId, {resolve, reject})
    ws.send(JSON.stringify({id: msgId, method, params}))
  })

ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    const {resolve} = pending.get(msg.id)
    pending.delete(msg.id)
    resolve(msg.result ?? msg.error)
  } else if (msg.method === 'Runtime.consoleAPICalled') {
    const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
    events.push(`[${msg.params.type}] ${text}`)
  } else if (msg.method === 'Runtime.exceptionThrown') {
    events.push(`[exception] ${msg.params.exceptionDetails.text} ${msg.params.exceptionDetails.exception?.description ?? ''}`)
  }
})

await new Promise((r) => ws.addEventListener('open', r, {once: true}))
await send('Runtime.enable')
await send('Page.enable')
await send('Page.navigate', {url})
await new Promise((r) => setTimeout(r, 2500))

const evaluate = async (expression) => {
  const res = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true})
  return res?.result?.value ?? res
}

await evaluate(`(() => { const b = document.getElementById('startBtn'); if (b) b.click(); return 'clicked' })()`)

const started = Date.now()
let report = null
while (Date.now() - started < waitMs) {
  await new Promise((r) => setTimeout(r, 500))
  report = await evaluate(`(() => ({
    hud: document.getElementById('hud')?.textContent,
    msg: document.getElementById('msg')?.textContent,
    hasCanvas: !!document.getElementById('camerafeed'),
    engine: !!window.XR8,
    videoReady: (() => { const v = document.getElementById('video'); return v ? v.readyState : -1 })(),
  }))()`)
  if (report?.hud && /found: true/.test(report.hud)) break
}

const logs = await evaluate(`window.__protoLog || null`)
console.log('REPORT', JSON.stringify(report, null, 2))
console.log('EVENTS', events.join('\n'))
console.log('LOGS', JSON.stringify(logs))
const shot = await send('Page.captureScreenshot', {format: 'png'})
if (shot?.data) {
  fs.writeFileSync('shot-tracking.png', Buffer.from(shot.data, 'base64'))
  console.log('screenshot saved shot-tracking.png')
}
ws.close()
