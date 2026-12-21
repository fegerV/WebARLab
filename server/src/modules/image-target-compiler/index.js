import {spawn} from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {config, paths} from '../../config.js'
import {targetDir} from '../media-storage/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const eighthWallWorker = path.join(here, 'worker.js')
const featureWorker = path.join(here, 'feature-worker.js')

export const COMPILER_VERSIONS = {
  '8thwall-oss': '1.0.0',
  mindar: '1.2.5',
  'opencv-wasm': '0.1.0-exp',
}

const MAX_CHILD_OUTPUT = 64 * 1024

/**
 * Runs a compiler worker in a child process with a hard timeout, isolated
 * temporary directory and reliable cleanup. The promise settles exactly once.
 * @param {string} workerPath
 * @param {object} job
 * @param {{timeoutMs?: number, onProgress?: (progress: number, stage: string) => void}} options
 */
export function runCompilerWorker(workerPath, job, {timeoutMs = config.compileTimeoutMs, onProgress} = {}) {
  const tmpDir = path.join(paths.tmp, `job-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  const payload = {...job, tmpDir}

  return new Promise((resolve, reject) => {
    let settled = false
    let stdoutBuffer = ''
    let stderr = ''
    let child
    let timer = null

    const cleanup = async () => {
      await fs.rm(tmpDir, {recursive: true, force: true}).catch(() => {})
    }
    const finish = (error, value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      cleanup().finally(() => {
        if (error) reject(error)
        else resolve(value)
      })
    }

    fs.mkdir(tmpDir, {recursive: true})
      .then(() => {
        child = spawn(process.execPath, [workerPath, JSON.stringify(payload)], {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {NODE_ENV: 'production'},
        })
        timer = setTimeout(() => {
          try {
            child.kill('SIGKILL')
          } catch {
            // Process already exited.
          }
          finish(new Error('Компиляция цели превысила лимит времени'))
        }, timeoutMs)

        child.stdout.on('data', (chunk) => {
          if (settled) return
          stdoutBuffer += chunk.toString()
          if (stdoutBuffer.length > MAX_CHILD_OUTPUT * 4) stdoutBuffer = stdoutBuffer.slice(-MAX_CHILD_OUTPUT * 4)
          let index
          while ((index = stdoutBuffer.indexOf('\n')) >= 0) {
            const line = stdoutBuffer.slice(0, index).trim()
            stdoutBuffer = stdoutBuffer.slice(index + 1)
            if (!line) continue
            let message
            try {
              message = JSON.parse(line)
            } catch {
              continue
            }
            if (message.type === 'progress') onProgress?.(message.progress, message.stage)
            if (message.type === 'done') finish(null, message)
            if (message.type === 'error') finish(new Error(message.message || 'Ошибка компилятора'))
          }
        })

        child.stderr.on('data', (chunk) => {
          stderr += chunk.toString()
          if (stderr.length > 20000) stderr = stderr.slice(-20000)
        })

        child.on('error', (error) => {
          finish(new Error(`Не удалось запустить компилятор: ${error.message}`))
        })

        child.on('exit', (exitCode, signal) => {
          if (settled) return
          if (exitCode === 0) {
            finish(new Error('Компилятор завершился без результата'))
            return
          }
          const details = stderr.trim() || (signal ? `сигнал ${signal}` : `код ${exitCode}`)
          finish(new Error(`Компилятор завершился с ошибкой: ${details}`))
        })
      })
      .catch((error) => finish(error))
  })
}

/**
 * Compiles an 8th Wall Image Target in a child process.
 * @param {{code: string, imagePath: string, name: string, fullCrop?: boolean,
 *          onProgress?: (progress: number, stage: string) => void}} options
 */
export async function compileImageTarget({code, imagePath, name, fullCrop = true, onProgress}) {
  const outDir = targetDir(code)
  await fs.mkdir(outDir, {recursive: true})
  const result = await runCompilerWorker(
    eighthWallWorker,
    {imagePath, outDir, name, fullCrop},
    {onProgress}
  )
  return {
    ...result,
    targetJson: path.basename(result.targetJson),
    format: '8thwall-image-target-json',
  }
}

/**
 * Compiles the feature description used by the experimental planar tracker.
 * @param {{code: string, imagePath: string,
 *          onProgress?: (progress: number, stage: string) => void}} options
 */
export async function compileFeatureTarget({code, imagePath, onProgress}) {
  const outDir = targetDir(code)
  await fs.mkdir(outDir, {recursive: true})
  const result = await runCompilerWorker(
    featureWorker,
    {imagePath, outDir},
    {onProgress}
  )
  return {
    ...result,
    featuresJson: path.basename(result.featuresJson),
    format: 'vportal-planar-features-json',
  }
}

/** Basic structural validation of an uploaded MindAR .mind artifact. */
export function validateMindBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 512) {
    return {ok: false, message: 'Файл .mind пустой или слишком маленький'}
  }
  if (buffer.length > 50 * 1024 * 1024) {
    return {ok: false, message: 'Файл .mind больше 50 МБ'}
  }
  const head = buffer.subarray(0, 64).toString('latin1').trimStart()
  if (head.startsWith('<') || head.startsWith('{')) {
    return {ok: false, message: 'Файл не является скомпилированной целью MindAR (.mind)'}
  }
  const text = buffer.toString('latin1')
  if (!text.includes('matchingData') || !text.includes('trackingData')) {
    return {ok: false, message: 'В файле .mind не найдены данные сопоставления и трекинга'}
  }
  return {ok: true}
}
