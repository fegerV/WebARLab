// One command for all tests: npm test
// Usage: node tests/run.mjs [--api-only] [--tracking-only] [--vision-only]
import fsp from 'node:fs/promises'
import {prepareProject} from './lib/client.mjs'
import {createReporter} from './lib/report.mjs'
import {assertBuildExists, startTestServer} from './lib/server.mjs'
import {runApiTests} from './api.test.mjs'
import {runBackupTests} from './backup.test.mjs'
import {runEngineTests} from './engines.test.mjs'
import {runTrackingTests} from './tracking.test.mjs'
import {runVisionTests} from './vision.test.mjs'

const args = new Set(process.argv.slice(2))
const apiOnly = args.has('--api-only')
const trackingOnly = args.has('--tracking-only')
const visionOnly = args.has('--vision-only')

const report = createReporter()
let server
let ctx
try {
  if (visionOnly) {
    console.log('\n=== Алгоритмы плоского трекера ===')
    await runVisionTests(report)
    report.summary()
    process.exit(report.failed === 0 ? 0 : 1)
  }
  assertBuildExists()
  console.log('Запуск тестового сервера с временным каталогом данных…')
  server = await startTestServer()
  ctx = await prepareProject(server.base)
  ctx.base = server.base

  if (!trackingOnly) {
    console.log('\n=== Алгоритмы плоского трекера ===')
    await runVisionTests(report)
    console.log('\n=== API ===')
    await runApiTests(server.base, ctx, report)
    console.log('\n=== Движки и цели ===')
    await runEngineTests(server.base, ctx, report)
    console.log('\n=== Резервное копирование ===')
    await runBackupTests(server, ctx, report)
  }
  if (!apiOnly) {
    console.log('\n=== Трекинг с подставной камерой ===')
    await runTrackingTests(ctx, report)
  }
} catch (error) {
  report.fail('запуск тестов', String(error?.message || error))
  if (error?.stack) console.error(error.stack)
} finally {
  if (ctx?.dir) await fsp.rm(ctx.dir, {recursive: true, force: true}).catch(() => {})
  await server?.stop()
}

report.summary()
process.exitCode = report.failed === 0 ? 0 : 1
