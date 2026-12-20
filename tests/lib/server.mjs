// Starts the real server on a free port with an isolated temporary data dir.
import {spawn} from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const fixtureVideo = path.join(rootDir, 'tests', 'fixtures', 'test.mp4')
export const DEFAULT_ADMIN_PASSWORD = 'test-admin-password-1'

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const {port} = server.address()
      server.close(() => resolve(port))
    })
  })
}

export function assertBuildExists() {
  const index = path.join(rootDir, 'web', 'dist', 'index.html')
  const engine = path.join(rootDir, 'web', 'dist', 'external', 'xr.js')
  if (!fs.existsSync(index) || !fs.existsSync(engine)) {
    throw new Error('Сборка web не найдена. Сначала выполните: npm run build')
  }
}

export async function startTestServer(env = {}) {
  assertBuildExists()
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'vportal-test-'))
  let output = ''
  const child = spawn(process.execPath, ['server/src/index.js'], {
    cwd: rootDir,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      PUBLIC_BASE_URL: base,
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: DEFAULT_ADMIN_PASSWORD,
      SECURE_COOKIES: 'false',
      LOG_LEVEL: 'warn',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (chunk) => (output += chunk.toString()))
  child.stderr.on('data', (chunk) => (output += chunk.toString()))

  let exited = false
  child.on('exit', () => (exited = true))

  const deadline = Date.now() + 20000
  let ready = false
  while (Date.now() < deadline) {
    if (exited) break
    try {
      const response = await fetch(`${base}/api/health`)
      if (response.ok) {
        ready = true
        break
      }
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  if (!ready) {
    child.kill()
    await fsp.rm(dataDir, {recursive: true, force: true}).catch(() => {})
    throw new Error(`Сервер не запустился на ${base}.\n${output.slice(-2000)}`)
  }

  const stop = async () => {
    if (!exited) {
      child.kill()
      const until = Date.now() + 5000
      while (!exited && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100))
      if (!exited) child.kill('SIGKILL')
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
    await fsp.rm(dataDir, {recursive: true, force: true}).catch(() => {})
  }

  return {base, port, dataDir, stop, logs: () => output}
}
