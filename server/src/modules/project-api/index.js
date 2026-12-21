import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import {pipeline} from 'node:stream/promises'
import QRCode from 'qrcode'
import {config, paths, publicBase} from '../../config.js'
import {db} from '../../db.js'
import {
  engineExists,
  getAdapter,
  listAdapters,
  playerConfig,
  targetUrls,
} from '../ar-engine-adapter/index.js'
import {
  COMPILER_VERSIONS,
  compileFeatureTarget,
  compileImageTarget,
  validateMindBuffer,
} from '../image-target-compiler/index.js'
import {
  ensureDirs,
  generateCode,
  inspectImage,
  inspectVideo,
  mediaDir,
  moveFile,
  removeProjectFiles,
  targetDir,
} from '../media-storage/index.js'
import {optimizeVideo, probeVideo} from '../video-processor/index.js'
import {
  SESSION_COOKIE,
  cookieOptions,
  createSession,
  destroySession,
  destroyUserSessions,
  findUserByUsername,
  readSession,
  updatePassword,
  verifyPassword,
} from '../auth/index.js'

const now = () => Date.now()
const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex')

function httpError(statusCode, message, code) {
  const error = new Error(message)
  error.statusCode = statusCode
  if (code) error.code = code
  return error
}

function parseQuality(row) {
  if (!row.quality_report) return null
  try {
    return JSON.parse(row.quality_report)
  } catch {
    return null
  }
}

const getProject = (id) => db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
const getProjectByCode = (code) => db.prepare('SELECT * FROM projects WHERE code = ?').get(code)
const getTargets = (projectId) =>
  db.prepare('SELECT * FROM project_targets WHERE project_id = ? ORDER BY engine_id').all(projectId)
const getTarget = (projectId, engineId) =>
  db.prepare('SELECT * FROM project_targets WHERE project_id = ? AND engine_id = ?').get(projectId, engineId)

function parseMeta(row) {
  if (!row?.meta_json) return null
  try {
    return JSON.parse(row.meta_json)
  } catch {
    return null
  }
}

export function targetDto(row, code) {
  if (!row) return null
  const adapter = getAdapter(row.engine_id)
  const urls = targetUrls(code, row.engine_id)
  const meta = parseMeta(row)
  return {
    engineId: row.engine_id,
    engineName: adapter?.name || row.engine_id,
    engineVersion: row.engine_version,
    compilerVersion: row.compiler_version,
    format: row.format,
    status: row.status,
    error: row.error || null,
    checksum: row.checksum || null,
    sourceImageHash: row.source_image_hash || null,
    meta,
    fileUrl: row.status === 'ready' ? urls?.url || null : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function projectDto(row, base) {
  if (!row) return null
  const targets = getTargets(row.id)
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    description: row.description,
    status: row.status,
    progress: row.progress,
    stage: row.stage,
    error: row.error,
    quality: parseQuality(row),
    image: row.image_file
      ? {url: `/api/projects/${row.id}/image`, width: row.image_width, height: row.image_height}
      : null,
    video: row.video_file
      ? {
        url: `/api/projects/${row.id}/video`,
        width: row.video_width,
        height: row.video_height,
        duration: row.video_duration,
        transcoded: Boolean(row.video_transcoded),
        warning: row.video_warning || null,
      }
      : null,
    soundDefault: Boolean(row.sound_default),
    centerFallbackDefault: Boolean(row.center_fallback_default),
    defaultEngine: row.default_engine || '8thwall-oss',
    targets: targets.map((target) => targetDto(target, row.code)),
    views: row.views,
    arUrl: `${base}/ar/${row.code}`,
    labUrl: `${base}/lab?code=${row.code}`,
    qrUrl: `/api/projects/${row.id}/qr.png`,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function update(id, fields) {
  const keys = Object.keys(fields)
  if (!keys.length) {
    db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now(), id)
    return
  }
  const sql = `UPDATE projects SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`
  db.prepare(sql).run(...keys.map((k) => fields[k]), now(), id)
}

function markTargetCompiling(projectId, engineId, adapter) {
  const timestamp = now()
  db.prepare(
    `INSERT INTO project_targets
      (project_id, engine_id, engine_version, compiler_version, format, file_path, status,
       error, checksum, source_image_hash, meta_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, '', 'compiling', NULL, NULL, NULL, NULL, ?, ?)
     ON CONFLICT(project_id, engine_id) DO UPDATE SET
       engine_version = excluded.engine_version,
       compiler_version = excluded.compiler_version,
       format = excluded.format,
       status = 'compiling',
       error = NULL,
       updated_at = excluded.updated_at`
  ).run(
    projectId,
    engineId,
    adapter.version,
    adapter.compilerVersion,
    adapter.targetFormat,
    timestamp,
    timestamp
  )
}

function markTargetError(projectId, engineId, message) {
  const timestamp = now()
  db.prepare(
    `UPDATE project_targets SET status = 'error', error = ?, updated_at = ?
     WHERE project_id = ? AND engine_id = ?`
  ).run(String(message || 'Ошибка компиляции'), timestamp, projectId, engineId)
  db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(timestamp, projectId)
}

function markTargetReady(projectId, engineId, {filePath, checksum, sourceImageHash, meta}) {
  const timestamp = now()
  const adapter = getAdapter(engineId)
  db.prepare(
    `INSERT INTO project_targets
      (project_id, engine_id, engine_version, compiler_version, format, file_path, status,
       error, checksum, source_image_hash, meta_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'ready', NULL, ?, ?, ?, ?, ?)
     ON CONFLICT(project_id, engine_id) DO UPDATE SET
       engine_version = excluded.engine_version,
       compiler_version = excluded.compiler_version,
       format = excluded.format,
       file_path = excluded.file_path,
       status = 'ready',
       error = NULL,
       checksum = excluded.checksum,
       source_image_hash = excluded.source_image_hash,
       meta_json = excluded.meta_json,
       updated_at = excluded.updated_at`
  ).run(
    projectId,
    engineId,
    adapter?.version || null,
    adapter?.compilerVersion || null,
    adapter?.targetFormat || null,
    filePath,
    checksum,
    sourceImageHash,
    meta ? JSON.stringify(meta) : null,
    timestamp,
    timestamp
  )
  db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(timestamp, projectId)
}

async function sourceImageHash(project) {
  if (!project.image_file) return null
  try {
    const buffer = await fsp.readFile(path.join(mediaDir(project.code), project.image_file))
    return sha256(buffer)
  } catch {
    return null
  }
}

async function runEngineTarget(projectId, engineId, {withProjectStatus = false, withVideo = false} = {}) {
  const project = getProject(projectId)
  if (!project || !project.image_file) return
  const adapter = getAdapter(engineId)
  if (!adapter || adapter.status === 'unavailable' || adapter.compileMode !== 'server') return

  const code = project.code
  const dir = mediaDir(code)
  const imagePath = path.join(dir, project.image_file)
  const imageHash = await sourceImageHash(project)

  try {
    markTargetCompiling(projectId, engineId, adapter)
    if (withProjectStatus) {
      update(projectId, {
        status: 'compiling',
        progress: 30,
        stage: engineId === '8thwall-oss' ? 'Компиляция Image Target' : 'Подготовка цели',
        error: null,
        video_warning: null,
      })
    }

    if (engineId === '8thwall-oss') {
      const result = await compileImageTarget({
        code,
        imagePath,
        name: code,
        fullCrop: true,
        onProgress: (progress, stage) => {
          if (withProjectStatus) update(projectId, {progress, stage})
        },
      })

      const targetPath = path.join(targetDir(code), result.targetJson)
      const checksum = sha256(await fsp.readFile(targetPath))
      markTargetReady(projectId, engineId, {
        filePath: result.targetJson,
        checksum,
        sourceImageHash: imageHash,
        meta: {
          width: result.width,
          height: result.height,
          qualityScore: result.quality?.score ?? null,
        },
      })

      const fields = {
        target_name: result.name,
        target_json: result.targetJson,
        image_width: result.width,
        image_height: result.height,
        quality_score: result.quality?.score ?? null,
        quality_report: JSON.stringify(result.quality ?? null),
      }

      if (withVideo) {
        const videoPath = path.join(dir, project.video_file)
        const probe = await probeVideo(videoPath)
        const optimized = await optimizeVideo({
          input: videoPath,
          output: path.join(dir, 'video-h264.mp4'),
          probe,
          onProgress: (progress, stage) => update(projectId, {progress, stage}),
        })
        const finalVideo = optimized.transcoded ? 'video-h264.mp4' : path.basename(optimized.videoPath)
        Object.assign(fields, {
          video_file: finalVideo,
          video_width: optimized.width,
          video_height: optimized.height,
          video_duration: optimized.duration ?? probe.duration,
          video_transcoded: optimized.transcoded ? 1 : 0,
          video_warning: optimized.warning ?? null,
        })
      }

      if (withProjectStatus) {
        update(projectId, {
          ...fields,
          status: 'ready',
          progress: 100,
          stage: 'Готово',
          error: null,
        })
      } else {
        update(projectId, fields)
      }
    } else if (engineId === 'opencv-wasm') {
      const result = await compileFeatureTarget({
        code,
        imagePath,
        onProgress: (progress, stage) => {
          if (withProjectStatus) update(projectId, {progress, stage})
        },
      })
      const artifactPath = path.join(targetDir(code), result.featuresJson)
      markTargetReady(projectId, engineId, {
        filePath: result.featuresJson,
        checksum: sha256(await fsp.readFile(artifactPath)),
        sourceImageHash: imageHash,
        meta: {
          width: result.width,
          height: result.height,
          keypoints: result.keypoints,
          algorithm: 'FAST-9 + rotated BRIEF-256 + RANSAC + LK',
        },
      })
      if (withProjectStatus) {
        update(projectId, {status: 'ready', progress: 100, stage: 'Готово', error: null})
      }
    }
  } catch (error) {
    const message = String(error?.message || error)
    markTargetError(projectId, engineId, message)
    if (withProjectStatus) {
      update(projectId, {
        status: 'error',
        stage: 'Ошибка обработки',
        error: message,
      })
    }
  }
}

// Compiles the 8th Wall target, optimizes the video and then starts the
// experimental OpenCV-compatible feature target in a separate queue slot.
// The 8th Wall slot is released as soon as the project becomes ready.
const compilationQueue = new Map()

export function queueCompilation(projectId) {
  const key = `${projectId}:8thwall-oss`
  if (compilationQueue.has(key)) return compilationQueue.get(key)
  const task = (async () => {
    await runEngineTarget(projectId, '8thwall-oss', {withProjectStatus: true, withVideo: true})
    const after = getProject(projectId)
    if (after?.status === 'ready') {
      queueTargetCompilation(projectId, 'opencv-wasm', {withProjectStatus: false})
    }
  })().finally(() => compilationQueue.delete(key))
  compilationQueue.set(key, task)
  return task
}

function queueTargetCompilation(projectId, engineId, options = {}) {
  const key = `${projectId}:${engineId}`
  if (compilationQueue.has(key)) return compilationQueue.get(key)
  const task = runEngineTarget(projectId, engineId, options).finally(() => compilationQueue.delete(key))
  compilationQueue.set(key, task)
  return task
}

function findArtifact(row, engineId) {
  let artifact = getTarget(row.id, engineId)
  if (!artifact && engineId === '8thwall-oss' && row.target_json) {
    artifact = {
      engine_id: '8thwall-oss',
      file_path: row.target_json,
      status: 'ready',
      error: null,
    }
  }
  if (!artifact) return {error: `Цель для движка ${engineId} ещё не подготовлена`}
  if (artifact.status === 'compiling') {
    return {error: `Цель для движка ${engineId} ещё компилируется`}
  }
  if (artifact.status !== 'ready') {
    return {error: artifact.error || `Цель для движка ${engineId} не собрана`}
  }
  const file = path.join(targetDir(row.code), artifact.file_path)
  if (!fs.existsSync(file)) {
    return {error: `Файл цели для движка ${engineId} не найден на диске`}
  }
  return {artifact, file}
}

export async function registerProjectApi(app) {
  app.decorateRequest('admin', null)

  app.addContentTypeParser('application/octet-stream', {parseAs: 'buffer'}, (request, body, done) => {
    done(null, body)
  })

  app.addHook('preHandler', async (request) => {
    if (!request.url.startsWith('/api/')) return
    if (request.url.startsWith('/api/ar/')) return
    if (request.url.startsWith('/api/auth/login')) return
    if (request.url === '/api/health') return
    if (request.url === '/api/admin/status') return
    if (request.url.startsWith('/api/engines')) return
    const token = request.cookies[SESSION_COOKIE]
    const session = readSession(token)
    if (!session) throw httpError(401, 'Требуется авторизация')
    request.admin = session
  })

  app.get('/api/health', async () => ({ok: true, time: now()}))

  app.get('/api/admin/status', async () => {
    const row = db.prepare('SELECT COUNT(*) AS count FROM users').get()
    return {hasAdmin: row.count > 0}
  })

  // ---- engines ------------------------------------------------------------
  app.get('/api/engines', async () => ({engines: listAdapters()}))

  // ---- auth ---------------------------------------------------------------
  app.post(
    '/api/auth/login',
    {config: {rateLimit: {max: 8, timeWindow: '5 minutes'}}},
    async (request, reply) => {
      const body = request.body || {}
      const username = String(body.username || '').trim()
      const password = String(body.password || '')
      const user = findUserByUsername(username)
      if (!user || !verifyPassword(password, user.password_hash)) {
        throw httpError(401, 'Неверный логин или пароль')
      }
      const session = createSession(user.id)
      reply.setCookie(SESSION_COOKIE, session.token, {
        ...cookieOptions(),
        expires: new Date(session.expiresAt),
      })
      return {username: user.username}
    }
  )

  app.post('/api/auth/logout', async (request, reply) => {
    destroySession(request.cookies[SESSION_COOKIE])
    reply.clearCookie(SESSION_COOKIE, cookieOptions())
    return {ok: true}
  })

  app.get('/api/auth/me', async (request) => ({username: request.admin.username}))

  app.post(
    '/api/auth/password',
    {config: {rateLimit: {max: 10, timeWindow: '15 minutes'}}},
    async (request, reply) => {
      const body = request.body || {}
      const currentPassword = String(body.currentPassword || '')
      const newPassword = String(body.newPassword || '')
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(request.admin.userId)
      if (!user || !verifyPassword(currentPassword, user.password_hash)) {
        throw httpError(401, 'Текущий пароль указан неверно')
      }
      if (newPassword.length < 12) {
        throw httpError(400, 'Новый пароль должен быть не короче 12 символов')
      }
      if (newPassword === currentPassword) {
        throw httpError(400, 'Новый пароль совпадает с текущим')
      }
      updatePassword(user.id, newPassword)
      // Revoke all sessions, then issue a fresh one for the current browser.
      destroyUserSessions(user.id)
      const session = createSession(user.id)
      reply.setCookie(SESSION_COOKIE, session.token, {
        ...cookieOptions(),
        expires: new Date(session.expiresAt),
      })
      return {ok: true, username: user.username}
    }
  )

  // ---- projects -----------------------------------------------------------
  app.get('/api/projects', async (request) => {
    const base = publicBase(request)
    const rows = db.prepare('SELECT * FROM projects ORDER BY updated_at DESC').all()
    return {projects: rows.map((row) => projectDto(row, base))}
  })

  app.get('/api/projects/:id', async (request) => {
    const row = getProject(Number(request.params.id))
    if (!row) throw httpError(404, 'Проект не найден')
    return {project: projectDto(row, publicBase(request))}
  })

  app.post('/api/projects', async (request, reply) => {
    if (!request.isMultipart()) throw httpError(400, 'Ожидается multipart/form-data')

    const fields = {}
    const uploaded = {}
    const code = generateCode()
    await ensureDirs(code)
    const dir = mediaDir(code)

    try {
      for await (const part of request.parts({
        limits: {
          fileSize: Math.max(config.maxVideoMb, config.maxImageMb) * 1024 * 1024,
          files: 2,
          fields: 20,
        },
      })) {
        if (part.type === 'field') {
          fields[part.fieldname] = String(part.value ?? '')
          continue
        }
        if (part.fieldname !== 'image' && part.fieldname !== 'video') {
          throw httpError(400, 'Неизвестное поле файла')
        }
        const limit =
          (part.fieldname === 'image' ? config.maxImageMb : config.maxVideoMb) * 1024 * 1024
        const tmpPath = path.join(dir, `upload-${part.fieldname}.bin`)
        try {
          await pipeline(part.file, fs.createWriteStream(tmpPath, {flags: 'w'}))
        } catch (error) {
          await fsp.rm(tmpPath, {force: true})
          if (error?.code === 'FST_REQ_FILE_TOO_LARGE' || /limit/i.test(String(error?.message))) {
            throw httpError(413, `Файл больше допустимого размера (${limit / 1024 / 1024} МБ)`)
          }
          throw error
        }
        if (part.file.truncated) {
          await fsp.rm(tmpPath, {force: true})
          throw httpError(413, `Файл больше допустимого размера (${limit / 1024 / 1024} МБ)`)
        }
        uploaded[part.fieldname] = tmpPath
      }

      if (!uploaded.image) throw httpError(400, 'Нужно загрузить фотографию (JPG, PNG или WebP)')
      if (!uploaded.video) throw httpError(400, 'Нужно загрузить видео (MP4)')

      const imageInfo = await inspectImage(uploaded.image)
      const videoInfo = await inspectVideo(uploaded.video)

      const imageFile = `image.${imageInfo.ext}`
      const videoFile = 'video.mp4'
      await moveFile(uploaded.image, path.join(dir, imageFile))
      await moveFile(uploaded.video, path.join(dir, videoFile))

      const title = String(fields.title || '').trim() || 'Без названия'
      const description = String(fields.description || '').trim()
      const soundDefault = fields.soundDefault === 'false' ? 0 : 1
      const centerFallbackDefault = fields.centerFallbackDefault === 'true' ? 1 : 0

      const result = db
        .prepare(
          `INSERT INTO projects
            (code, title, description, status, progress, stage, image_file, image_mime,
             image_width, image_height, video_file, video_mime, sound_default,
             center_fallback_default, default_engine, created_at, updated_at)
           VALUES (?, ?, ?, 'compiling', 25, 'Файлы сохранены', ?, ?, ?, ?, ?, ?, ?, ?, '8thwall-oss', ?, ?)`
        )
        .run(
          code,
          title,
          description,
          imageFile,
          imageInfo.mime,
          imageInfo.width,
          imageInfo.height,
          videoFile,
          videoInfo.mime,
          soundDefault,
          centerFallbackDefault,
          now(),
          now()
        )

      const projectId = Number(result.lastInsertRowid)
      queueCompilation(projectId)

      const row = getProject(projectId)
      reply.code(201)
      return {project: projectDto(row, publicBase(request))}
    } catch (error) {
      await removeProjectFiles(code).catch(() => {})
      throw error
    }
  })

  app.patch('/api/projects/:id', async (request) => {
    const id = Number(request.params.id)
    const row = getProject(id)
    if (!row) throw httpError(404, 'Проект не найден')
    const body = request.body || {}
    const fields = {}
    if (typeof body.title === 'string') fields.title = body.title.trim() || row.title
    if (typeof body.description === 'string') fields.description = body.description.trim()
    if (typeof body.soundDefault === 'boolean') fields.sound_default = body.soundDefault ? 1 : 0
    if (typeof body.centerFallbackDefault === 'boolean') {
      fields.center_fallback_default = body.centerFallbackDefault ? 1 : 0
    }
    if (typeof body.defaultEngine === 'string') {
      const engineId = body.defaultEngine
      if (!engineExists(engineId)) throw httpError(400, `Неизвестный AR-движок: ${engineId}`)
      const adapter = getAdapter(engineId)
      if (adapter.status === 'unavailable') {
        throw httpError(409, `Движок ${adapter.name} недоступен и не может быть выбран по умолчанию`)
      }
      const artifact = findArtifact(row, engineId)
      if (artifact.error) {
        throw httpError(409, `Нельзя выбрать движок по умолчанию: ${artifact.error}`)
      }
      fields.default_engine = engineId
    }
    update(id, fields)
    return {project: projectDto(getProject(id), publicBase(request))}
  })

  app.post('/api/projects/:id/recompile', async (request, reply) => {
    const id = Number(request.params.id)
    const row = getProject(id)
    if (!row) throw httpError(404, 'Проект не найден')
    if (row.status === 'compiling' || compilationQueue.has(`${id}:8thwall-oss`)) {
      throw httpError(409, 'Обработка уже идёт')
    }
    update(id, {
      status: 'compiling',
      progress: 30,
      stage: 'Компиляция Image Target',
      error: null,
      video_warning: null,
    })
    queueCompilation(id)
    reply.code(202)
    return {project: projectDto(getProject(id), publicBase(request))}
  })

  // ---- multi-engine targets ------------------------------------------------
  app.get('/api/projects/:id/targets', async (request) => {
    const row = getProject(Number(request.params.id))
    if (!row) throw httpError(404, 'Проект не найден')
    return {targets: getTargets(row.id).map((target) => targetDto(target, row.code))}
  })

  app.post('/api/projects/:id/targets/compile-all', async (request, reply) => {
    const id = Number(request.params.id)
    const row = getProject(id)
    if (!row) throw httpError(404, 'Проект не найден')
    if (!row.image_file) throw httpError(409, 'У проекта нет изображения')
    const queued = []
    const skipped = []
    for (const adapter of listAdapters()) {
      if (adapter.status === 'unavailable') {
        skipped.push({engineId: adapter.id, reason: adapter.statusReason})
        continue
      }
      if (adapter.compileMode === 'client') {
        skipped.push({
          engineId: adapter.id,
          reason: 'Компиляция .mind выполняется локальным компилятором MindAR в браузере администратора',
          clientCompile: true,
        })
        continue
      }
      const existing = getTarget(id, adapter.id)
      if (existing?.status === 'compiling') continue
      markTargetCompiling(id, adapter.id, adapter)
      queueTargetCompilation(id, adapter.id, {
        withProjectStatus: adapter.id === '8thwall-oss',
        withVideo: false,
      })
      queued.push(adapter.id)
    }
    reply.code(202)
    return {queued, skipped, project: projectDto(getProject(id), publicBase(request))}
  })

  app.post('/api/projects/:id/targets/:engine/compile', async (request, reply) => {
    const id = Number(request.params.id)
    const engineId = String(request.params.engine)
    const row = getProject(id)
    if (!row) throw httpError(404, 'Проект не найден')
    if (!engineExists(engineId)) throw httpError(404, `Неизвестный AR-движок: ${engineId}`)
    const adapter = getAdapter(engineId)
    if (adapter.status === 'unavailable') {
      throw httpError(409, `Движок ${adapter.name} недоступен: ${adapter.statusReason || 'нет ресурсов'}`)
    }
    if (adapter.compileMode === 'client') {
      throw httpError(
        422,
        `Цель ${adapter.name} компилируется локальным компилятором в браузере администратора и затем загружается на сервер.`,
        'CLIENT_COMPILE_REQUIRED'
      )
    }
    if (!row.image_file) throw httpError(409, 'У проекта нет изображения')
    const existing = getTarget(id, engineId)
    if (existing?.status === 'compiling' || compilationQueue.has(`${id}:${engineId}`)) {
      throw httpError(409, 'Компиляция этого движка уже идёт')
    }
    if (engineId === '8thwall-oss') {
      if (row.status === 'compiling' && compilationQueue.has(`${id}:8thwall-oss`)) {
        throw httpError(409, 'Обработка уже идёт')
      }
      update(id, {status: 'compiling', progress: 30, stage: 'Компиляция Image Target', error: null})
      markTargetCompiling(id, engineId, adapter)
      queueTargetCompilation(id, engineId, {withProjectStatus: true, withVideo: false})
    } else {
      markTargetCompiling(id, engineId, adapter)
      queueTargetCompilation(id, engineId, {withProjectStatus: false})
    }
    reply.code(202)
    return {project: projectDto(getProject(id), publicBase(request))}
  })

  app.put(
    '/api/projects/:id/targets/mindar',
    {bodyLimit: 52 * 1024 * 1024},
    async (request) => {
      const id = Number(request.params.id)
      const row = getProject(id)
      if (!row) throw httpError(404, 'Проект не найден')
      const adapter = getAdapter('mindar')
      if (adapter.status === 'unavailable') {
        throw httpError(409, `Движок ${adapter.name} недоступен: ${adapter.statusReason}`)
      }
      const buffer = Buffer.isBuffer(request.body) ? request.body : null
      const validation = validateMindBuffer(buffer)
      if (!validation.ok) throw httpError(400, validation.message)

      const dir = targetDir(row.code)
      await fsp.mkdir(dir, {recursive: true})
      const fileName = 'target.mind'
      const finalPath = path.join(dir, fileName)
      const tmpPath = path.join(dir, `target.mind.${Date.now()}.tmp`)
      await fsp.writeFile(tmpPath, buffer)
      await fsp.rename(tmpPath, finalPath)

      const width = Number(request.query.width) || row.image_width || null
      const height = Number(request.query.height) || row.image_height || null
      markTargetReady(id, 'mindar', {
        filePath: fileName,
        checksum: sha256(buffer),
        sourceImageHash: await sourceImageHash(row),
        meta: {width, height, compiler: 'mindar-compiler-1.2.5', compiledIn: 'browser'},
      })
      return {project: projectDto(getProject(id), publicBase(request))}
    }
  )

  app.delete('/api/projects/:id', async (request) => {
    const id = Number(request.params.id)
    const row = getProject(id)
    if (!row) throw httpError(404, 'Проект не найден')
    db.prepare('DELETE FROM projects WHERE id = ?').run(id)
    await removeProjectFiles(row.code)
    return {ok: true}
  })

  app.get('/api/projects/:id/image', async (request, reply) => {
    const row = getProject(Number(request.params.id))
    if (!row?.image_file) throw httpError(404, 'Изображение не найдено')
    return reply.sendFile(`${row.code}/${row.image_file}`, paths.media, {cacheControl: false})
  })

  app.get('/api/projects/:id/video', async (request, reply) => {
    const row = getProject(Number(request.params.id))
    if (!row?.video_file) throw httpError(404, 'Видео не найдено')
    return reply.sendFile(`${row.code}/${row.video_file}`, paths.media, {cacheControl: false})
  })

  app.get('/api/projects/:id/qr.png', async (request, reply) => {
    const row = getProject(Number(request.params.id))
    if (!row) throw httpError(404, 'Проект не найден')
    const url = `${publicBase(request)}/ar/${row.code}`
    const buffer = await QRCode.toBuffer(url, {
      type: 'png',
      width: Math.min(1200, Math.max(256, Number(request.query.size) || 512)),
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {dark: '#000000', light: '#ffffff'},
    })
    reply.header('content-type', 'image/png')
    reply.header('content-disposition', `attachment; filename="v-portal-${row.code}.png"`)
    return reply.send(buffer)
  })

  app.get('/api/projects/:id/qr.svg', async (request, reply) => {
    const row = getProject(Number(request.params.id))
    if (!row) throw httpError(404, 'Проект не найден')
    const url = `${publicBase(request)}/ar/${row.code}`
    const svg = await QRCode.toString(url, {type: 'svg', margin: 2, errorCorrectionLevel: 'M'})
    reply.header('content-type', 'image/svg+xml')
    return reply.send(svg)
  })

  // ---- public player ------------------------------------------------------
  const findReady = (code) => {
    const row = getProjectByCode(String(code || ''))
    if (!row || row.status !== 'ready') return null
    return row
  }

  app.get(
    '/api/ar/:code',
    {config: {rateLimit: {max: 120, timeWindow: '1 minute'}}},
    async (request) => {
      const row = findReady(request.params.code)
      if (!row) throw httpError(404, 'AR-проект не найден')
      const requested = typeof request.query.engine === 'string' ? request.query.engine.trim() : ''
      const engineId = requested || row.default_engine || '8thwall-oss'
      if (!engineExists(engineId)) {
        throw httpError(404, `Неизвестный AR-движок: ${engineId}`, 'ENGINE_UNKNOWN')
      }
      const adapter = getAdapter(engineId)
      if (adapter.status === 'unavailable') {
        throw httpError(
          409,
          `Движок ${adapter.name} недоступен: ${adapter.statusReason || 'отсутствуют локальные ресурсы'}`,
          'ENGINE_UNAVAILABLE'
        )
      }
      const artifact = findArtifact(row, engineId)
      if (artifact.error) {
        throw httpError(
          409,
          `${artifact.error}. Выберите другой движок или соберите цель в админ-панели.`,
          'TARGET_NOT_READY'
        )
      }
      const base = publicBase(request)
      const targetName = row.target_name || row.title
      const engine = playerConfig({adapterId: engineId, code: row.code, origin: base, targetName})
      const meta = parseMeta(artifact.artifact)
      return {
        project: {
          code: row.code,
          title: row.title,
          description: row.description,
          targetName,
          image: {url: `/api/ar/${row.code}/image`, width: row.image_width, height: row.image_height},
          soundDefault: Boolean(row.sound_default),
          centerFallbackDefault: Boolean(row.center_fallback_default),
          defaultEngine: row.default_engine || '8thwall-oss',
        },
        engine,
        target: {
          ...engine.target,
          name: targetName,
          width: meta?.width ?? row.image_width ?? null,
          height: meta?.height ?? row.image_height ?? null,
          checksum: artifact.artifact.checksum || null,
        },
        video: {
          url: `/api/ar/${row.code}/video`,
          width: row.video_width,
          height: row.video_height,
          duration: row.video_duration,
        },
      }
    }
  )

  const requireArtifact = (row, engineId) => {
    const artifact = findArtifact(row, engineId)
    if (artifact.error) throw httpError(404, artifact.error)
    return artifact
  }

  app.get('/api/ar/:code/target', async (request, reply) => {
    const row = findReady(request.params.code)
    if (!row) throw httpError(404, 'Image Target не найден')
    const engine = typeof request.query.engine === 'string' ? request.query.engine : '8thwall-oss'
    if (engine !== '8thwall-oss') throw httpError(404, 'Image Target этого формата отдаётся другим эндпоинтом')
    const {file} = requireArtifact(row, '8thwall-oss')
    let data
    try {
      data = JSON.parse(await fsp.readFile(file, 'utf8'))
    } catch {
      throw httpError(404, 'Image Target не найден')
    }
    data.imagePath = `${publicBase(request)}/api/ar/${row.code}/target-image`
    data.metadata = {code: row.code, title: row.title}
    reply.header('cache-control', 'public, max-age=300')
    return reply.send(data)
  })

  app.get('/api/ar/:code/target-image', async (request, reply) => {
    const row = findReady(request.params.code)
    if (!row) throw httpError(404, 'Image Target не найден')
    const engine =
      (typeof request.query.engine === 'string' && request.query.engine) ||
      row.default_engine ||
      '8thwall-oss'
    if (engine === '8thwall-oss') {
      const {file} = requireArtifact(row, '8thwall-oss')
      let data
      try {
        data = JSON.parse(await fsp.readFile(file, 'utf8'))
      } catch {
        throw httpError(404, 'Image Target не найден')
      }
      const luminance = data?.resources?.luminanceImage
      if (!luminance) throw httpError(404, 'Image Target не найден')
      return reply.sendFile(`${row.code}/${luminance}`, paths.targets, {cacheControl: true, maxAge: 300000})
    }
    if (!row.image_file) throw httpError(404, 'Изображение цели не найдено')
    return reply.sendFile(`${row.code}/${row.image_file}`, paths.media, {cacheControl: true, maxAge: 300000})
  })

  app.get('/api/ar/:code/target.mind', async (request, reply) => {
    const row = findReady(request.params.code)
    if (!row) throw httpError(404, 'Цель MindAR не найдена')
    const {file} = requireArtifact(row, 'mindar')
    reply.header('cache-control', 'public, max-age=300')
    reply.header('content-type', 'application/octet-stream')
    return reply.send(fs.createReadStream(file))
  })

  app.get('/api/ar/:code/target.features.json', async (request, reply) => {
    const row = findReady(request.params.code)
    if (!row) throw httpError(404, 'Цель OpenCV-трекера не найдена')
    const {file} = requireArtifact(row, 'opencv-wasm')
    reply.header('cache-control', 'public, max-age=300')
    reply.header('content-type', 'application/json; charset=utf-8')
    return reply.send(fs.createReadStream(file))
  })

  app.get('/api/ar/:code/image', async (request, reply) => {
    const row = findReady(request.params.code)
    if (!row?.image_file) throw httpError(404, 'Изображение не найдено')
    return reply.sendFile(`${row.code}/${row.image_file}`, paths.media, {cacheControl: true, maxAge: 3600000})
  })

  app.get('/api/ar/:code/video', async (request, reply) => {
    const row = findReady(request.params.code)
    if (!row?.video_file) throw httpError(404, 'Видео не найдено')
    return reply.sendFile(`${row.code}/${row.video_file}`, paths.media, {cacheControl: true, maxAge: 3600000})
  })

  app.get('/api/ar/:code/qr.png', async (request, reply) => {
    const row = findReady(request.params.code)
    if (!row) throw httpError(404, 'Проект не найден')
    const buffer = await QRCode.toBuffer(`${publicBase(request)}/ar/${row.code}`, {
      type: 'png',
      width: 512,
      margin: 2,
      errorCorrectionLevel: 'M',
    })
    reply.header('content-type', 'image/png')
    return reply.send(buffer)
  })

  app.post(
    '/api/ar/:code/view',
    {config: {rateLimit: {max: 30, timeWindow: '1 minute'}}},
    async (request) => {
      const row = findReady(request.params.code)
      if (!row) throw httpError(404, 'AR-проект не найден')
      db.prepare('UPDATE projects SET views = views + 1 WHERE id = ?').run(row.id)
      return {ok: true}
    }
  )
}
