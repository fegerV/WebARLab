const port = 9222
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = targets.find((t) => t.type === 'page' && t.url.includes('localhost:8443'))
if (!page) { console.log('NO PAGE', targets.map(t=>t.url)); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const ev = []
const send = (method, params = {}) => new Promise((res) => { const m = ++id; pending.set(m, res); ws.send(JSON.stringify({id: m, method, params})) })
ws.addEventListener('message', (e) => {
  const msg = JSON.parse(e.data)
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result ?? msg.error); pending.delete(msg.id) }
  else if (msg.method === 'Runtime.consoleAPICalled') ev.push(`[${msg.params.type}] ` + (msg.params.args||[]).map(a=>a.value ?? a.description ?? '').join(' '))
  else if (msg.method === 'Runtime.exceptionThrown') ev.push('[exception] ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text))
  else if (msg.method === 'Log.entryAdded') ev.push(`[log:${msg.params.entry.level}] ${msg.params.entry.text}`)
})
await new Promise((r) => ws.addEventListener('open', r, {once: true}))
await send('Runtime.enable'); await send('Log.enable')
await send('Page.enable')
await send('Page.reload', {ignoreCache: true})
await new Promise((r) => setTimeout(r, 2000))
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true})
  return r?.result?.value ?? r?.exceptionDetails ?? r
}
console.log('engine probe:', await evaluate(`JSON.stringify({
  XR8: !!window.XR8,
  keys: window.XR8 ? Object.keys(window.XR8) : null,
  three: !!(window.XR8 && window.XR8.Threejs),
  gl: !!(window.XR8 && window.XR8.GlTextureRenderer),
  xc: !!(window.XR8 && window.XR8.XrController),
})`))
console.log('click:', await evaluate(`(() => { const b = document.getElementById('startBtn'); b.click(); return 'ok' })()`))
await new Promise((r) => setTimeout(r, 4000))
console.log('state:', await evaluate(`JSON.stringify({msg: document.getElementById('msg').textContent, canvas: !!document.getElementById('camerafeed'), hud: document.getElementById('hud').textContent})`))
console.log('events:\n' + ev.join('\n'))
ws.close()
