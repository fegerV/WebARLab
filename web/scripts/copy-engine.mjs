// Copy local AR engine runtimes into the web app's public folder so the player
// loads them from our own server (no CDN):
//   - 8th Wall open-source engine build (from node_modules/@8thwall/engine/dist)
//   - MindAR 1.2.5 bundles (vendored in web/vendor/mindar, MIT)
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const candidates = [
  path.resolve(here, '..', 'node_modules', '@8thwall', 'engine', 'dist'),
  path.resolve(here, '..', '..', 'node_modules', '@8thwall', 'engine', 'dist'),
]
const from = candidates.find((p) => fs.existsSync(p))
const to = path.resolve(here, '..', 'public', 'external')

if (!fs.existsSync(from)) {
  console.warn(`[copy-engine] 8th Wall engine dist not found at ${candidates.join(' or ')}`)
} else {
  fs.mkdirSync(to, {recursive: true})
  for (const entry of fs.readdirSync(from)) {
    fs.cpSync(path.join(from, entry), path.join(to, entry), {recursive: true, force: true})
  }
  console.log(`[copy-engine] copied 8th Wall engine files to ${to}`)
}

const mindarFrom = path.resolve(here, '..', 'vendor', 'mindar')
const mindarTo = path.join(to, 'mindar')
if (fs.existsSync(mindarFrom)) {
  fs.mkdirSync(mindarTo, {recursive: true})
  for (const entry of fs.readdirSync(mindarFrom)) {
    fs.cpSync(path.join(mindarFrom, entry), path.join(mindarTo, entry), {recursive: true, force: true})
  }
  console.log(`[copy-engine] copied MindAR runtime files to ${mindarTo}`)
} else {
  console.warn(`[copy-engine] MindAR vendor directory not found at ${mindarFrom}`)
}
