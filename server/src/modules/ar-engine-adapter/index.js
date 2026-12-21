// AR Engine Adapter registry (server side).
// One source of truth for engine identifiers, versions, licenses, capabilities
// and runtime asset availability. The player and the lab ask the API for the
// selected engine; the API never silently switches engines.
import fs from 'node:fs'
import path from 'node:path'
import {config} from '../../config.js'

const ENGINE_DEFINITIONS = {
  '8thwall-oss': {
    id: '8thwall-oss',
    name: '8th Wall (open source, MIT)',
    version: '0.1.0',
    license: 'MIT',
    trackingMode: 'pose',
    description:
      'Открытый движок 8th Wall 0.1.0: Image Targets без SLAM. Возвращает 3D-позу цели (position, rotation, scale).',
    targetFormat: '8thwall-image-target-json',
    targetExtension: '.json',
    compileMode: 'server',
    scriptUrl: '/external/xr.js',
    chunks: {slam: '/external/xr-tracking.js'},
    runtimeDir: '/external/',
    runtimeFiles: ['external/xr.js', 'external/xr-tracking.js'],
    compilerVersion: '1.0.0',
    capabilities: {
      imageTargets: true,
      slam: false,
      face: true,
      sky: true,
      keyRequired: false,
      cloudRequired: false,
      runtimeSmoothing: false,
      targetQualityApi: false,
      cameraInfo: false,
      frameLatency: false,
    },
  },
  mindar: {
    id: 'mindar',
    name: 'MindAR',
    version: '1.2.5',
    license: 'MIT',
    trackingMode: 'pose',
    description:
      'MindAR 1.2.5 (image tracking, Three.js). Возвращает 4×4 worldMatrix плоскости цели, вычисленную движком; ' +
      'цель компилируется в формат .mind локальным компилятором MindAR в браузере администратора.',
    targetFormat: 'mindar-mind',
    targetExtension: '.mind',
    compileMode: 'client',
    scriptUrl: '/external/mindar/mindar-image-three.prod.js',
    compilerUrl: '/external/mindar/mindar-image.prod.js',
    chunks: {},
    runtimeDir: '/external/mindar/',
    runtimeFiles: [
      'external/mindar/mindar-image-three.prod.js',
      'external/mindar/mindar-image.prod.js',
    ],
    compilerVersion: '1.2.5',
    capabilities: {
      imageTargets: true,
      slam: false,
      face: false,
      sky: false,
      keyRequired: false,
      cloudRequired: false,
      runtimeSmoothing: true,
      targetQualityApi: false,
      cameraInfo: true,
      frameLatency: false,
    },
  },
  'opencv-wasm': {
    id: 'opencv-wasm',
    name: 'OpenCV WASM (экспериментальный)',
    version: '0.1.0-exp',
    license: 'Apache-2.0 (OpenCV) / MIT (реализация V-Portal)',
    trackingMode: 'homography',
    description:
      'Экспериментальный плоский трекер: FAST-9 + повёрнутый BRIEF-256, сопоставление Хэмминга с ratio test, ' +
      'RANSAC-гомография, проверка четырёх углов, оптический поток Лукаса–Канады в Web Worker. ' +
      'Готовой сборки OpenCV.js WASM в офлайн-окружении нет, поэтому конвейер реализован собственным JS-кодом; ' +
      'идентификатор opencv-wasm сохранён для совместимости. Возвращает только 2D-гомографию (без 3D-позы).',
    targetFormat: 'vportal-planar-features-json',
    targetExtension: '.json',
    compileMode: 'server',
    scriptUrl: null,
    statusReason:
      'Готовая сборка OpenCV.js WASM отсутствует в офлайн-окружении. Конвейер FAST/BRIEF/RANSAC/LK ' +
      'реализован собственным JS-кодом в Web Worker; идентификатор opencv-wasm сохранён. Только 2D-гомография.',
    chunks: {},
    runtimeDir: '/external/opencv/',
    runtimeFiles: [],
    compilerVersion: '0.1.0-exp',
    capabilities: {
      imageTargets: true,
      slam: false,
      face: false,
      sky: false,
      keyRequired: false,
      cloudRequired: false,
      runtimeSmoothing: true,
      targetQualityApi: false,
      cameraInfo: true,
      frameLatency: true,
    },
  },
}

function runtimeAvailable(definition) {
  return definition.runtimeFiles.every((file) => fs.existsSync(path.join(config.webDist, file)))
}

function withRuntimeStatus(definition) {
  if (definition.id === 'opencv-wasm') {
    return {...definition, status: 'experimental', statusReason: definition.statusReason || null}
  }
  const available = runtimeAvailable(definition)
  return {
    ...definition,
    status: available ? 'ready' : 'unavailable',
    statusReason: available
      ? null
      : `Не найдены локальные файлы движка: ${definition.runtimeFiles
        .filter((file) => !fs.existsSync(path.join(config.webDist, file)))
        .map((file) => `web/dist/${file}`)
        .join(', ')}. Выполните npm run build.`,
  }
}

export function getAdapter(id) {
  const definition = ENGINE_DEFINITIONS[id]
  return definition ? withRuntimeStatus(definition) : null
}

export function listAdapters() {
  return Object.values(ENGINE_DEFINITIONS).map(withRuntimeStatus)
}

export function engineExists(id) {
  return Object.prototype.hasOwnProperty.call(ENGINE_DEFINITIONS, id)
}

export function isEngineUsable(id) {
  const adapter = getAdapter(id)
  return Boolean(adapter && adapter.status !== 'unavailable')
}

export function targetUrls(code, engineId) {
  const adapter = getAdapter(engineId)
  if (!adapter) return null
  if (engineId === '8thwall-oss') {
    return {
      jsonUrl: `/api/ar/${code}/target`,
      imageUrl: `/api/ar/${code}/target-image`,
      url: `/api/ar/${code}/target`,
    }
  }
  if (engineId === 'mindar') {
    return {
      jsonUrl: `/api/ar/${code}/target.mind`,
      imageUrl: `/api/ar/${code}/target-image?engine=mindar`,
      url: `/api/ar/${code}/target.mind`,
    }
  }
  return {
    jsonUrl: `/api/ar/${code}/target.features.json`,
    imageUrl: `/api/ar/${code}/target-image?engine=${engineId}`,
    url: `/api/ar/${code}/target.features.json`,
  }
}

export function playerConfig({adapterId, code, origin, targetName}) {
  const adapter = getAdapter(adapterId)
  if (!adapter) {
    const error = new Error(`Неизвестный AR-движок: ${adapterId}`)
    error.statusCode = 404
    error.code = 'ENGINE_UNKNOWN'
    throw error
  }
  if (adapter.status === 'unavailable') {
    const error = new Error(
      `Движок ${adapter.name} недоступен: ${adapter.statusReason || 'отсутствуют локальные ресурсы'}`
    )
    error.statusCode = 409
    error.code = 'ENGINE_UNAVAILABLE'
    throw error
  }
  const urls = targetUrls(code, adapterId)
  const absolute = (url) => (url ? `${origin}${url}` : null)
  const chunks = {}
  for (const [key, value] of Object.entries(adapter.chunks || {})) chunks[key] = absolute(value)
  return {
    id: adapter.id,
    adapter: adapter.id,
    name: adapter.name,
    version: adapter.version,
    license: adapter.license,
    trackingMode: adapter.trackingMode,
    status: adapter.status,
    description: adapter.description,
    targetFormat: adapter.targetFormat,
    compileMode: adapter.compileMode,
    // Absolute URL: the engine resolves the chunk URL with `new URL()`.
    scriptUrl: absolute(adapter.scriptUrl),
    compilerUrl: absolute(adapter.compilerUrl),
    chunks,
    runtimeDir: `${origin}${adapter.runtimeDir}`,
    capabilities: adapter.capabilities,
    target: {
      jsonUrl: urls.jsonUrl,
      url: urls.url,
      imageUrl: urls.imageUrl,
      name: targetName,
      format: adapter.targetFormat,
    },
  }
}
