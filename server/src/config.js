import 'dotenv/config'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..')

const bool = (value, fallback = false) =>
  value === undefined ? fallback : /^(1|true|yes|on)$/i.test(String(value))

const int = (value, fallback) => {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export const config = {
  env: process.env.NODE_ENV || 'development',
  host: process.env.HOST || '0.0.0.0',
  port: int(process.env.PORT, 3000),
  trustProxy: bool(process.env.TRUST_PROXY, false),

  dataDir: path.resolve(root, process.env.DATA_DIR || 'data'),
  webDist: path.resolve(root, process.env.WEB_DIST || path.join('web', 'dist')),

  // Public base URL used for QR codes and for the engine chunk URL.
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),

  adminUsername: process.env.ADMIN_USERNAME || 'admin',
  adminPassword: process.env.ADMIN_PASSWORD || '',
  sessionTtlHours: int(process.env.SESSION_TTL_HOURS, 12),
  secureCookies: bool(process.env.SECURE_COOKIES, true),

  maxImageMb: int(process.env.MAX_IMAGE_MB, 15),
  maxVideoMb: int(process.env.MAX_VIDEO_MB, 200),
  compileTimeoutMs: int(process.env.COMPILE_TIMEOUT_MS, 120000),

  ffmpegPath: process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobePath: process.env.FFPROBE_PATH || 'ffprobe',

  engineAdapter: process.env.AR_ENGINE_ADAPTER || '8thwall-oss',
}

export const paths = {
  root,
  db: path.join(config.dataDir, 'app.db'),
  media: path.join(config.dataDir, 'media'),
  targets: path.join(config.dataDir, 'targets'),
  tmp: path.join(config.dataDir, 'tmp'),
}

export function publicBase(req) {
  if (config.publicBaseUrl) return config.publicBaseUrl
  const proto = (req?.headers['x-forwarded-proto'] || req?.protocol || 'http').split(',')[0].trim()
  const host = req?.headers['x-forwarded-host'] || req?.headers.host || `localhost:${config.port}`
  return `${proto}://${String(host).split(',')[0].trim()}`
}
