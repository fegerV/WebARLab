// Verified backup and restore for SQLite + project files (media, targets).
//
//   node scripts/backup.mjs backup [--out <dir>] [--data <dir>]
//   node scripts/backup.mjs verify <backupDir>
//   node scripts/backup.mjs restore <backupDir> [--data <dir>] [--force]
//
// Backup uses SQLite VACUUM INTO for a consistent database snapshot (safe while
// the server is running in WAL mode) and copies media/ and targets/. A manifest
// with SHA-256 checksums of every file is written. Restore verifies checksums
// and SQLite integrity before touching the data directory, keeps a safety copy
// of the current data and verifies the restored database afterwards.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'

const require = createRequire(import.meta.url)
function loadDatabase() {
  const candidates = [
    'better-sqlite3',
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'node_modules', 'better-sqlite3'),
  ]
  let lastError
  for (const candidate of candidates) {
    try {
      return require(candidate)
    } catch (error) {
      lastError = error
    }
  }
  throw lastError
}
const Database = loadDatabase()

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

function parseArgs(argv) {
  const args = {_: []}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--out' || arg === '--data') {
      args[arg.slice(2)] = argv[++i]
    } else if (arg === '--force') {
      args.force = true
    } else if (arg.startsWith('--')) {
      throw new Error(`Неизвестный параметр: ${arg}`)
    } else {
      args._.push(arg)
    }
  }
  return args
}

function resolveDataDir(explicit) {
  if (explicit) return path.resolve(explicit)
  return path.resolve(root, process.env.DATA_DIR || 'data')
}

function sha256File(file) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(file))
  return hash.digest('hex')
}

function walkFiles(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, base, out)
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'))
  }
  return out
}

function timestamp() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

function sqlQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

function inspectDatabase(dbPath) {
  const db = new Database(dbPath, {readonly: true, fileMustExist: true})
  try {
    const integrity = db.pragma('integrity_check', {simple: true})
    const projects = db.prepare('SELECT COUNT(*) AS count FROM projects').get().count
    const targets = db.prepare('SELECT COUNT(*) AS count FROM project_targets').get().count
    const users = db.prepare('SELECT COUNT(*) AS count FROM users').get().count
    return {integrity, projects, targets, users}
  } finally {
    db.close()
  }
}

function backup(args) {
  const dataDir = resolveDataDir(args.data)
  const dbPath = path.join(dataDir, 'app.db')
  if (!fs.existsSync(dbPath)) throw new Error(`База данных не найдена: ${dbPath}`)
  const outDir = path.resolve(args.out || path.join(root, 'backups', `backup-${timestamp()}`))
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length) {
    throw new Error(`Каталог резервной копии уже существует и не пуст: ${outDir}`)
  }
  fs.mkdirSync(outDir, {recursive: true})

  // Consistent SQLite snapshot (works while the server is running).
  const snapshotPath = path.join(outDir, 'app.db')
  const db = new Database(dbPath, {readonly: true, fileMustExist: true})
  try {
    db.exec(`VACUUM INTO ${sqlQuote(snapshotPath)}`)
  } finally {
    db.close()
  }

  for (const dirName of ['media', 'targets']) {
    const source = path.join(dataDir, dirName)
    if (fs.existsSync(source)) {
      fs.cpSync(source, path.join(outDir, dirName), {recursive: true})
    }
  }

  const info = inspectDatabase(snapshotPath)
  if (info.integrity !== 'ok') throw new Error(`Проверка целостности снимка БД не пройдена: ${info.integrity}`)

  const files = {}
  for (const relative of walkFiles(outDir)) {
    const full = path.join(outDir, relative)
    files[relative] = {size: fs.statSync(full).size, sha256: sha256File(full)}
  }
  const manifest = {
    format: 'vportal-backup-v1',
    createdAt: new Date().toISOString(),
    sourceDataDir: dataDir,
    counts: {projects: info.projects, targets: info.targets, users: info.users},
    files,
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  console.log(`Резервная копия создана: ${outDir}`)
  console.log(`Файлов: ${Object.keys(files).length}, проектов: ${info.projects}, целей: ${info.targets}, пользователей: ${info.users}`)
  return outDir
}

function verifyBackup(backupDir) {
  const dir = path.resolve(backupDir)
  const manifestPath = path.join(dir, 'manifest.json')
  if (!fs.existsSync(manifestPath)) throw new Error(`manifest.json не найден в ${dir}`)
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  if (manifest.format !== 'vportal-backup-v1') throw new Error(`Неизвестный формат копии: ${manifest.format}`)

  for (const [relative, meta] of Object.entries(manifest.files || {})) {
    const full = path.join(dir, relative)
    if (!fs.existsSync(full)) throw new Error(`В копии отсутствует файл: ${relative}`)
    const stat = fs.statSync(full)
    if (stat.size !== meta.size) throw new Error(`Размер файла не совпадает: ${relative}`)
    const digest = sha256File(full)
    if (digest !== meta.sha256) throw new Error(`Контрольная сумма не совпадает: ${relative}`)
  }
  // Reject unexpected extra files in the database/media part of the backup.
  for (const relative of walkFiles(dir)) {
    if (relative === 'manifest.json') continue
    if (!(relative in (manifest.files || {}))) throw new Error(`Лишний файл в копии: ${relative}`)
  }

  const dbPath = path.join(dir, 'app.db')
  if (!fs.existsSync(dbPath)) throw new Error('В копии отсутствует app.db')
  const info = inspectDatabase(dbPath)
  if (info.integrity !== 'ok') throw new Error(`Целостность БД не подтверждена: ${info.integrity}`)
  if (manifest.counts) {
    if (info.projects !== manifest.counts.projects) {
      throw new Error(`Число проектов не совпадает с манифестом: ${info.projects} != ${manifest.counts.projects}`)
    }
    if (info.targets !== manifest.counts.targets) {
      throw new Error(`Число целей не совпадает с манифестом: ${info.targets} != ${manifest.counts.targets}`)
    }
  }
  return {dir, manifest, info}
}

function restore(args) {
  const backupDir = args._[1]
  if (!backupDir) throw new Error('Укажите каталог резервной копии: restore <backupDir>')
  const {dir, manifest, info} = verifyBackup(backupDir)
  const dataDir = resolveDataDir(args.data)
  const dbPath = path.join(dataDir, 'app.db')

  if (fs.existsSync(dataDir) && fs.readdirSync(dataDir).length && !args.force) {
    throw new Error(
      `Каталог данных не пуст: ${dataDir}. Остановите сервер и повторите с --force (текущие данные будут сохранены в соседний каталог pre-restore).`
    )
  }

  // Safety copy of the current data before replacing anything.
  let safetyDir = null
  if (fs.existsSync(dataDir) && fs.readdirSync(dataDir).length) {
    safetyDir = `${dataDir}.pre-restore-${timestamp()}`
    fs.cpSync(dataDir, safetyDir, {recursive: true})
    console.log(`Текущие данные сохранены в: ${safetyDir}`)
  }

  fs.mkdirSync(dataDir, {recursive: true})
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${dbPath}${suffix}`
    if (fs.existsSync(file)) fs.rmSync(file, {force: true})
  }
  for (const dirName of ['media', 'targets']) {
    const target = path.join(dataDir, dirName)
    if (fs.existsSync(target)) fs.rmSync(target, {recursive: true, force: true})
    const source = path.join(dir, dirName)
    if (fs.existsSync(source)) fs.cpSync(source, target, {recursive: true})
  }
  fs.copyFileSync(path.join(dir, 'app.db'), dbPath)

  const restored = inspectDatabase(dbPath)
  if (restored.integrity !== 'ok') throw new Error(`Целостность восстановленной БД не подтверждена: ${restored.integrity}`)
  if (manifest.counts && restored.projects !== manifest.counts.projects) {
    throw new Error(`Число проектов после восстановления не совпадает: ${restored.projects} != ${manifest.counts.projects}`)
  }
  console.log(`Данные восстановлены в: ${dataDir}`)
  console.log(`Проверено: проектов ${restored.projects}, целей ${restored.targets}, пользователей ${restored.users}, целостность ${restored.integrity}`)
  if (safetyDir) console.log(`Откат: скопируйте ${safetyDir} обратно в ${dataDir} при необходимости.`)
  return {dataDir, restored, safetyDir}
}

const args = parseArgs(process.argv.slice(2))
const command = args._[0]
try {
  if (command === 'backup') {
    backup(args)
  } else if (command === 'verify') {
    if (!args._[1]) throw new Error('Укажите каталог резервной копии: verify <backupDir>')
    const {dir, info} = verifyBackup(args._[1])
    console.log(`Копия проверена: ${dir}`)
    console.log(`Целостность: ${info.integrity}, проектов: ${info.projects}, целей: ${info.targets}, пользователей: ${info.users}`)
  } else if (command === 'restore') {
    restore(args)
  } else {
    console.log('Использование:')
    console.log('  node scripts/backup.mjs backup [--out <dir>] [--data <dir>]')
    console.log('  node scripts/backup.mjs verify <backupDir>')
    console.log('  node scripts/backup.mjs restore <backupDir> [--data <dir>] [--force]')
    process.exitCode = command ? 1 : 0
  }
} catch (error) {
  console.error(`Ошибка: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
