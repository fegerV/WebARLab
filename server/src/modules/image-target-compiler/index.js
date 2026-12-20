import {spawn} from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {config} from '../../config.js'
import {targetDir} from '../media-storage/index.js'
import {paths} from '../../config.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const workerPath = path.join(here, 'worker.js')

/**
 * Compiles an image target in a child process.
 * @param {{code: string, imagePath: string, name: string, fullCrop?: boolean,
 *          onProgress?: (progress: number, stage: string) => void}} options
 */
export function compileImageTarget({code, imagePath, name, fullCrop = true, onProgress}) {
  const outDir = targetDir(code)
  const job = {imagePath, outDir, name, dataDir: paths.tmp, fullCrop}
  fs.mkdir(paths.tmp, {recursive: true}).catch(() => {})

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [workerPath, JSON.stringify(job)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {NODE_ENV: 'production'},
    })

    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('Компиляция Image Target превысила лимит времени'))
    }, config.compileTimeoutMs)

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString()
      let index
      while ((index = stdout.indexOf('\n')) >= 0) {
        const line = stdout.slice(0, index).trim()
        stdout = stdout.slice(index + 1)
        if (!line) continue
        let payload
        try {
          payload = JSON.parse(line)
        } catch {
          continue
        }
        if (payload.type === 'progress') onProgress?.(payload.progress, payload.stage)
        if (payload.type === 'done') {
          clearTimeout(timer)
          resolve(payload)
        }
        if (payload.type === 'error') {
          clearTimeout(timer)
          reject(new Error(payload.message))
        }
      }
    })

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
    })

    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })

    child.on('exit', async (exitCode) => {
      clearTimeout(timer)
      await fs.rm(path.join(paths.tmp, 'normalized-' + child.pid + '.jpg'), {force: true}).catch(() => {})
      if (exitCode !== 0) reject(new Error(stderr.trim() || `Компилятор завершился с кодом ${exitCode}`))
    })
  })
}
