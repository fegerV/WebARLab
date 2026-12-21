// Uniform engine registry for the client (ESM dynamic imports, no require()).
// The player, the lab and the API only know the registry identifiers:
//   8thwall-oss | mindar | opencv-wasm
// Each adapter has an explicit status: ready | experimental | unavailable.
import type {AREngineAdapter} from './engineAdapter'
import type {ARSessionOptions, EngineCapabilities, EngineStatus, SmoothingSettings, TrackingResult} from './types'

export interface EngineDescriptor {
  id: string
  name: string
  version: string
  license: string
  trackingMode: 'pose' | 'homography'
  status: EngineStatus
  statusReason: string | null
  description: string
  capabilities: EngineCapabilities
}

export const ENGINE_IDS = ['8thwall-oss', 'mindar', 'opencv-wasm'] as const
export type EngineId = (typeof ENGINE_IDS)[number]

export const ENGINE_DESCRIPTORS: EngineDescriptor[] = [
  {
    id: '8thwall-oss',
    name: '8th Wall (open source)',
    version: '0.1.0',
    license: 'MIT',
    trackingMode: 'pose',
    status: 'ready',
    statusReason: null,
    description: 'Контрольный движок: Image Targets без SLAM, 3D-поза цели из публичного API движка.',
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
  {
    id: 'mindar',
    name: 'MindAR',
    version: '1.2.5',
    license: 'MIT',
    trackingMode: 'pose',
    status: 'ready',
    statusReason: null,
    description:
      'MindAR 1.2.5 (image tracking): 4×4 worldMatrix плоскости цели от движка, цель в формате .mind.',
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
  {
    id: 'opencv-wasm',
    name: 'OpenCV WASM (экспериментальный)',
    version: '0.1.0-exp',
    license: 'Apache-2.0 (OpenCV) / MIT (реализация V-Portal)',
    trackingMode: 'homography',
    status: 'experimental',
    statusReason:
      'Сборка OpenCV.js WASM недоступна в офлайн-окружении. Конвейер FAST/BRIEF/RANSAC/LK реализован собственным JS-кодом в Web Worker; идентификатор opencv-wasm сохранён.',
    description:
      'Экспериментальный плоский трекер: FAST-9 + BRIEF-256, RANSAC-гомография, оптический поток Лукаса–Канады. Только 2D-гомография.',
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
]

export function isEngineId(id: string): id is EngineId {
  return (ENGINE_IDS as readonly string[]).includes(id)
}

export function getEngineDescriptor(id: string): EngineDescriptor | undefined {
  return ENGINE_DESCRIPTORS.find((descriptor) => descriptor.id === id)
}

type SessionConstructor = new (options: ARSessionOptions) => import('./engineAdapter').AREngineSession

type AdapterModule =
  | {EighthWallSession: SessionConstructor}
  | {MindARSession: SessionConstructor}
  | {OpenCVWasmSession: SessionConstructor}

const loaders: Record<EngineId, () => Promise<AdapterModule>> = {
  '8thwall-oss': () => import('./eighthWallAdapter'),
  mindar: () => import('./mindarAdapter'),
  'opencv-wasm': () => import('./opencvWasmAdapter'),
}

function sessionClass(id: EngineId, mod: AdapterModule): SessionConstructor {
  if (id === '8thwall-oss') return (mod as {EighthWallSession: SessionConstructor}).EighthWallSession
  if (id === 'mindar') return (mod as {MindARSession: SessionConstructor}).MindARSession
  return (mod as {OpenCVWasmSession: SessionConstructor}).OpenCVWasmSession
}

const adapterCache = new Map<string, Promise<AREngineAdapter>>()

/** Loads the adapter module with a dynamic ESM import and builds its descriptor. */
export function loadAdapter(id: string): Promise<AREngineAdapter> {
  const cached = adapterCache.get(id)
  if (cached) return cached
  if (!isEngineId(id)) {
    return Promise.reject(new Error(`Неизвестный AR-движок: ${id}`))
  }
  const descriptor = getEngineDescriptor(id)!
  const promise = loaders[id]()
    .then((mod) => {
      const Session = sessionClass(id, mod)
      const adapter: AREngineAdapter = {
        id: descriptor.id,
        name: descriptor.name,
        version: descriptor.version,
        license: descriptor.license,
        trackingMode: descriptor.trackingMode,
        status: descriptor.status,
        statusReason: descriptor.statusReason,
        capabilities: descriptor.capabilities,
        createSession: (options) => new Session(options),
      }
      return adapter
    })
    .catch((error) => {
      adapterCache.delete(id)
      throw new Error(
        `Не удалось загрузить модуль движка ${descriptor.name}: ${error instanceof Error ? error.message : String(error)}`
      )
    })
  adapterCache.set(id, promise)
  return promise
}

export interface EngineSessionHandle {
  adapter: AREngineAdapter
  session: import('./engineAdapter').AREngineSession
}

/** Creates a session for the given engine id; throws for unknown ids. */
export async function createEngineSession(
  id: string,
  options: ARSessionOptions
): Promise<EngineSessionHandle> {
  const adapter = await loadAdapter(id)
  if (adapter.status === 'unavailable') {
    throw new Error(`Движок ${adapter.name} недоступен: ${adapter.statusReason || 'нет ресурсов'}`)
  }
  return {adapter, session: adapter.createSession(options)}
}

/** Re-exported for convenience; keeps the old named import working. */
export const engineRegistry = ENGINE_DESCRIPTORS

export type {ARSessionOptions, SmoothingSettings, TrackingResult}
