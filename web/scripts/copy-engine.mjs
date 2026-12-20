// Copy the 8th Wall open-source engine build into the web app's public folder
// so the player loads it from our own server (no CDN).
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
  console.warn(`[copy-engine] engine dist not found at ${from}`)
  process.exit(0)
}

fs.rmSync(to, {recursive: true, force: true})
fs.cpSync(from, to, {recursive: true})
console.log(`[copy-engine] copied 8th Wall engine to ${to}`)
