import fs from 'node:fs'
import path from 'node:path'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import multipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import rateLimit from '@fastify/rate-limit'
import {config, paths} from './config.js'
import {ensureAdminUser} from './modules/auth/index.js'
import {registerProjectApi} from './modules/project-api/index.js'
import {ffmpegAvailable} from './modules/video-processor/index.js'

const app = Fastify({
  logger: {level: process.env.LOG_LEVEL || 'info'},
  trustProxy: config.trustProxy,
  bodyLimit: 1024 * 1024,
})

await app.register(cookie)
await app.register(rateLimit, {global: false})
await app.register(multipart, {
  limits: {
    fileSize: Math.max(config.maxImageMb, config.maxVideoMb) * 1024 * 1024,
    files: 2,
    fields: 20,
  },
})

// Project media (images, video) and generated targets.
await app.register(fastifyStatic, {
  root: paths.media,
  prefix: '/media/',
  decorateReply: true,
  index: false,
  list: false,
  maxAge: '1h',
})
await app.register(fastifyStatic, {
  root: paths.targets,
  prefix: '/targets/',
  decorateReply: false,
  index: false,
  list: false,
})

// Built web app and the local 8th Wall engine files.
const engineDir = path.join(config.webDist, 'external')
if (fs.existsSync(engineDir)) {
  await app.register(fastifyStatic, {
    root: engineDir,
    prefix: '/external/',
    decorateReply: false,
    index: false,
    list: false,
    maxAge: '7d',
  })
}

if (fs.existsSync(config.webDist)) {
  await app.register(fastifyStatic, {
    root: config.webDist,
    prefix: '/',
    decorateReply: false,
    index: ['index.html'],
    wildcard: false,
  })
}

await registerProjectApi(app)

app.setNotFoundHandler(async (request, reply) => {
  if (request.url.startsWith('/api/')) {
    reply.code(404).send({message: 'Не найдено'})
    return
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    reply.code(405).send({message: 'Метод не разрешён'})
    return
  }
  const indexFile = path.join(config.webDist, 'index.html')
  if (!fs.existsSync(indexFile)) {
    reply.code(503).send({message: 'Сборка интерфейса не найдена. Выполните npm run build.'})
    return
  }
  reply.type('text/html').send(fs.readFileSync(indexFile))
})

app.setErrorHandler((error, request, reply) => {
  const statusCode = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500
  if (statusCode >= 500) request.log.error({err: error}, 'request failed')
  reply.code(statusCode).send({
    message: statusCode >= 500 ? 'Внутренняя ошибка сервера' : error.message,
    ...(error.code && statusCode < 500 ? {code: error.code} : {}),
  })
})

const admin = ensureAdminUser()
if (admin.warning) app.log.warn(admin.warning)
if (admin.created) app.log.info(`Создан администратор: ${config.adminUsername}`)

// Video optimization is optional: warn when ffmpeg is missing.
if (!(await ffmpegAvailable())) {
  app.log.warn(
    `FFmpeg не найден (FFMPEG_PATH=${config.ffmpegPath}): видео не будет оптимизировано в H.264/AAC с faststart.`
  )
}

// Warn when the engine build is missing instead of failing at runtime.
if (!fs.existsSync(path.join(config.webDist, 'external', 'xr.js'))) {
  app.log.warn('Файлы движка 8th Wall не найдены в web/dist/external. Выполните npm run build.')
}

const shutdown = async () => {
  await app.close()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

try {
  await app.listen({host: config.host, port: config.port})
  app.log.info(`V-Portal WebAR Lab: http://${config.host}:${config.port}`)
} catch (error) {
  app.log.error(error)
  process.exit(1)
}
