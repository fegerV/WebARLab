const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json()
const page = targets.find((t) => t.type === 'page' && t.url.includes('localhost:8443'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const notes = []
const send = (method, params = {}) => new Promise((res) => { const m = ++id; pending.set(m, res); ws.send(JSON.stringify({id: m, method, params})) })
ws.addEventListener('message', (e) => {
  const msg = JSON.parse(e.data)
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result ?? msg.error); pending.delete(msg.id); return }
  if (msg.method === 'Network.loadingFailed') notes.push('FAIL ' + msg.params.errorText + ' ' + (msg.params.blockedReason || ''))
  if (msg.method === 'Network.responseReceived') {
    const r = msg.params.response
    if (r.mimeType.includes('html') && (r.url.endsWith('.js') || r.url.endsWith('.mjs'))) notes.push('HTML_AS_JS ' + r.url)
  }
  if (msg.method === 'Network.requestWillBeSent') {
    if (msg.params.request.url.includes('localhost:8443')) notes.push('REQ ' + msg.params.request.url.replace('https://localhost:8443', ''))
  }
})
await new Promise((r) => ws.addEventListener('open', r, {once: true}))
await send('Network.enable'); await send('Runtime.enable'); await send('Page.enable')
await send('Page.reload', {ignoreCache: true})
await new Promise((r) => setTimeout(r, 6000))
console.log([...new Set(notes)].join('\n'))
ws.close()
