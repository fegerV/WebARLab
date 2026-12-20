import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import {pipeline} from 'node:stream/promises'
import QRCode from 'qrcode'
import {config, paths, publicBase} from '../../config.js'
import {db} from '../../db.js'
import {playerConfig} from '../ar-engine-adapter/index.js'
import {compileImageTarget} from '../image-target-compiler/index.js'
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
  findUserByUsername,
  readSession,
  verifyPassword,
} from '../auth/index.js'

const now = () => Date.now()

function httpError(statusCode, message) {
  const error = new Error(message)
  error.statusCode = statusCode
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

export function projectDto(row, base) {
  if (!row) return null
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
    views: row.views,
    arUrl: `${base}/ar/${row.code}`,
    labUrl: `${base}/lab?code=${row.code}`,
    qrUrl: `/api/projects/${row.id}/qr.png`,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

const getProject = (id) => db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
const getProjectByCode = (code) => db.prepare('SELECT * FROM projects WHERE code = ?').get(code)

function update(id, fields) {
  const keys = Object.keys(fields)
  if (!keys.length) return
  const sql = `UPDATE projects SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`
  db.prepare(sql).run(...keys.map((k) => fields[k]), now(), id)
}

// Compiles the image target and prepares the video. Runs after the HTTP answer.
async function runCompilation(projectId) {
  const project = getProject(projectId)
  if (!project || !project.image_file || !project.video_file) return

  const code = project.code
  const dir = mediaDir(code)
  const imagePath = path.join(dir, project.image_file)
  const videoPath = path.join(dir, project.video_file)

  try {
    update(projectId, {
      status: 'compiling',
      progress: 30,
      stage: 'Компиляция Image Target',
      error: null,
      video_warning: null,
    })

    const result = await compileImageTarget({
      code,
      imagePath,
      name: code,
      fullCrop: true,
      onProgress: (progress, stage) => update(projectId, {progress, stage}),
    })

    const probe = await probeVideo(videoPath)
    const optimized = await optimizeVideo({
      input: videoPath,
      output: path.join(dir, 'video-h264.mp4'),
      probe,
      onProgress: (progress, stage) => update(projectId, {progress, stage}),
    })

    const finalVideo = optimized.transcoded
      ? 'video-h264.mp4'
      : path.basename(optimized.videoPath)

    update(projectId, {
      status: 'ready',
      progress: 100,
      stage: 'Готово',
      error: null,
      target_name: result.name,
      target_json: path.basename(result.targetJson),
      image_width: result.width,
      image_height: result.height,
      quality_score: result.quality?.score ?? null,
      quality_report: JSON.stringify(result.quality ?? null),
      video_file: finalVideo,
      video_width: optimized.width,
      video_height: optimized.height,
      video_duration: optimized.duration ?? probe.duration,
      video_transcoded: optimized.transcoded ? 1 : 0,
      video_warning: optimized.warning ?? null,
    })
  } catch (error) {
    update(projectId, {
      status: 'error',
      stage: 'Ошибка обработки',
      error: String(error?.message || error),
    })
  }
}

const compilationQueue = new Map()

export function queueCompilation(projectId) {
  if (compilationQueue.has(projectId)) return compilationQueue.get(projectId)
  const task = runCompilation(projectId).finally(() => compilationQueue.delete(projectId))
  compilationQueue.set(projectId, task)
  return task
}

export async function registerProjectApi(app) {
  app.decorateRequest('admin', null)

  app.addHook('preHandler', async (request) => {
    if (!request.url.startsWith('/api/')) return
    if (request.url.startsWith('/api/ar/')) return
    if (request.url.startsWith('/api/auth/login')) return
    if (request.url === '/api/health') return
    if (request.url === '/api/admin/status') return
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
             center_fallback_default, created_at, updated_at)
           VALUES (?, ?, ?, 'compiling', 25, 'Файлы сохранены', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
    update(id, fields)
    return {project: projectDto(getProject(id), publicBase(request))}
  })

  app.post('/api/projects/:id/recompile', async (request, reply) => {
    const id = Number(request.params.id)
    const row = getProject(id)
    if (!row) throw httpError(404, 'Проект не найден')
    if (row.status === 'compiling') throw httpError(409, 'Обработка уже идёт')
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
      const base = publicBase(request)
      const engine = playerConfig({
        adapterId: config.engineAdapter,
        code: row.code,
        origin: base,
      })
      return {
        project: {
          code: row.code,
          title: row.title,
          description: row.description,
          targetName: row.target_name,
          image: {url: `/api/ar/${row.code}/image`, width: row.image_width, height: row.image_height},
          soundDefault: Boolean(row.sound_default),
          centerFallbackDefault: Boolean(row.center_fallback_default),
        },
        engine,
        target: {
          ...engine.target,
          name: row.target_name,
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

  app.get('/api/ar/:code/target', async (request, reply) => {
    const row = findReady(request.params.code)
    if (!row?.target_json) throw httpError(404, 'Image Target не найден')
    const file = path.join(targetDir(row.code), row.target_json)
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
    if (!row?.target_json) throw httpError(404, 'Image Target не найден')
    const file = path.join(targetDir(row.code), row.target_json)
    let data
    try {
      data = JSON.parse(await fsp.readFile(file, 'utf8'))
    } catch {
      throw httpError(404, 'Image Target не найден')
    }
    const luminance = data?.resources?.luminanceImage
    if (!luminance) throw httpError(404, 'Image Target не найден')
    return reply.sendFile(`${row.code}/${luminance}`, paths.targets, {cacheControl: true, maxAge: 300000})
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
