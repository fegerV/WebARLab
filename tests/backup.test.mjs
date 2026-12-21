// Backup/restore tests: consistent SQLite snapshot + files, checksum verify,
// restore into a fresh data dir, tamper detection and --force safety copy.
import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createReporter} from './lib/report.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const script = path.join(rootDir, 'scripts', 'backup.mjs')

function runBackup(args, env = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: {...process.env, ...env},
    timeout: 60000,
  })
}

export async function runBackupTests(server, ctx, report = createReporter('backup')) {
  const workDir = path.join(ctx.dir, 'backup-test')
  await fsp.mkdir(workDir, {recursive: true})
  const backupDir = path.join(workDir, 'backup-1')

  // ---- backup ---------------------------------------------------------------
  const created = runBackup(['backup', '--data', server.dataDir, '--out', backupDir])
  const manifestPath = path.join(backupDir, 'manifest.json')
  const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null
  report.check(
    'backup создаёт согласованный снимок SQLite, файлы и manifest с контрольными суммами',
    created.status === 0 &&
      Boolean(manifest) &&
      manifest.format === 'vportal-backup-v1' &&
      manifest.counts?.projects >= 1 &&
      manifest.counts?.targets >= 1 &&
      Boolean(manifest.files?.['app.db']?.sha256) &&
      fs.existsSync(path.join(backupDir, 'media')) &&
      fs.existsSync(path.join(backupDir, 'targets')),
    created.status === 0 ? `projects=${manifest?.counts?.projects} targets=${manifest?.counts?.targets} files=${Object.keys(manifest?.files || {}).length}` : created.stderr || created.stdout
  )

  // ---- verify ---------------------------------------------------------------
  const verified = runBackup(['verify', backupDir])
  report.check(
    'verify подтверждает целостность БД и контрольные суммы файлов',
    verified.status === 0 && /Целостность: ok/.test(verified.stdout || ''),
    (verified.stdout || verified.stderr || '').trim().split('\n').slice(-2).join(' | ')
  )

  // ---- restore into a fresh data directory ----------------------------------
  const restoredDir = path.join(workDir, 'restored-data')
  const restored = runBackup(['restore', backupDir, '--data', restoredDir])
  const restoredManifest = fs.existsSync(path.join(restoredDir, 'app.db'))
  report.check(
    'restore востанавливает БД и файлы в новый каталог и проверяет целостность',
    restored.status === 0 &&
      restoredManifest &&
      fs.existsSync(path.join(restoredDir, 'media')) &&
      fs.existsSync(path.join(restoredDir, 'targets')) &&
      new RegExp(`проектов ${manifest?.counts?.projects}`).test(restored.stdout || ''),
    (restored.stdout || restored.stderr || '').trim().split('\n').slice(-2).join(' | ')
  )

  // ---- tampered backup must be rejected -------------------------------------
  const tamperedDir = path.join(workDir, 'backup-tampered')
  await fsp.cp(backupDir, tamperedDir, {recursive: true})
  const mediaFiles = manifest ? Object.keys(manifest.files).filter((name) => name.startsWith('media/')) : []
  const victim = path.join(tamperedDir, mediaFiles[0] || 'app.db')
  await fsp.appendFile(victim, Buffer.from('tampered'))
  const tampered = runBackup(['verify', tamperedDir])
  const tamperedRestore = runBackup(['restore', tamperedDir, '--data', path.join(workDir, 'never')])
  report.check(
    'повреждённая копия отклоняется verify и restore',
    tampered.status !== 0 &&
      tamperedRestore.status !== 0 &&
      !fs.existsSync(path.join(workDir, 'never')),
    `${(tampered.stderr || '').trim()} / restore=${tamperedRestore.status}`
  )

  // ---- restore over existing data requires --force and keeps safety copy ----
  const blocked = runBackup(['restore', backupDir, '--data', restoredDir])
  const forced = runBackup(['restore', backupDir, '--data', restoredDir, '--force'])
  const safetyCopies = fs
    .readdirSync(workDir)
    .filter((name) => name.startsWith('restored-data.pre-restore-'))
  report.check(
    'restore в непустой каталог требует --force и сохраняет копию прежних данных',
    blocked.status !== 0 && forced.status === 0 && safetyCopies.length === 1,
    `blocked=${blocked.status} forced=${forced.status} safety=${safetyCopies.join(',')}`
  )

  return report
}
