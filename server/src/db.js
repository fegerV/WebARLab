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
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_projects_code ON projects(code);
`)

// Migrate databases created before video_warning was added.
const projectColumns = db.prepare('PRAGMA table_info(projects)').all().map((column) => column.name)
if (!projectColumns.includes('video_warning')) {
  db.exec('ALTER TABLE projects ADD COLUMN video_warning TEXT')
}
