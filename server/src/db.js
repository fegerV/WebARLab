import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import {config, paths} from './config.js'

for (const dir of [config.dataDir, paths.media, paths.targets, paths.tmp]) {
  fs.mkdirSync(dir, {recursive: true})
}

export const db = new Database(paths.db)
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  progress INTEGER NOT NULL DEFAULT 0,
  stage TEXT NOT NULL DEFAULT '',
  error TEXT,
  image_file TEXT,
  image_mime TEXT,
  image_width INTEGER,
  image_height INTEGER,
  target_name TEXT,
  target_json TEXT,
  quality_score INTEGER,
  quality_report TEXT,
  video_file TEXT,
  video_mime TEXT,
  video_width INTEGER,
  video_height INTEGER,
  video_duration REAL,
  video_transcoded INTEGER NOT NULL DEFAULT 0,
  video_warning TEXT,
  sound_default INTEGER NOT NULL DEFAULT 1,
  center_fallback_default INTEGER NOT NULL DEFAULT 0,
  views INTEGER NOT NULL DEFAULT 0,
  default_engine TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_projects_code ON projects(code);

CREATE TABLE IF NOT EXISTS project_targets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  engine_id TEXT NOT NULL,
  engine_version TEXT NOT NULL,
  compiler_version TEXT NOT NULL,
  format TEXT NOT NULL,
  file_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready',
  error TEXT,
  checksum TEXT,
  source_image_hash TEXT,
  meta_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(project_id, engine_id)
);

CREATE INDEX IF NOT EXISTS idx_project_targets_project ON project_targets(project_id);
`)

// Migrate databases created before video_warning was added.
const projectColumns = db.prepare('PRAGMA table_info(projects)').all().map((column) => column.name)
if (!projectColumns.includes('video_warning')) {
  db.exec('ALTER TABLE projects ADD COLUMN video_warning TEXT')
}
if (!projectColumns.includes('default_engine')) {
  db.exec('ALTER TABLE projects ADD COLUMN default_engine TEXT')
}

const sha256File = (file) => {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch {
    return null
  }
}

// Migrate legacy single-target projects: the existing 8th Wall target JSON
// becomes the first row of project_targets. Projects and QR codes keep working.
const legacyProjects = db
  .prepare("SELECT id, code, image_file, target_name, target_json, created_at, updated_at FROM projects WHERE target_json IS NOT NULL AND target_json <> ''")
  .all()
const insertLegacyTarget = db.prepare(
  `INSERT OR IGNORE INTO project_targets
    (project_id, engine_id, engine_version, compiler_version, format, file_path, status,
     error, checksum, source_image_hash, meta_json, created_at, updated_at)
   VALUES (?, '8thwall-oss', '0.1.0', '1.0.0', '8thwall-image-target-json', ?, 'ready', NULL, ?, ?, NULL, ?, ?)`
)
for (const row of legacyProjects) {
  const targetFile = path.join(paths.targets, row.code, row.target_json)
  const imageFile = row.image_file ? path.join(paths.media, row.code, row.image_file) : null
  insertLegacyTarget.run(
    row.id,
    row.target_json,
    sha256File(targetFile),
    imageFile ? sha256File(imageFile) : null,
    row.updated_at || row.created_at || Date.now(),
    row.updated_at || row.created_at || Date.now()
  )
}
