// Uniform engine registry for client and server.
// Each adapter implements AREngineAdapter. The player, the lab and the API only
// know the registry, so a new engine is added here and in the server descriptor,
// without touching the rest of the code.
import type {AREngineAdapter, AREngineSession} from './engineAdapter'
import type {ARSessionOptions} from './engineAdapter'
import type {PlayerEngineConfig} from './types'

/** Build the player-facing engine descriptor from the adapter and the server URLs. */
export function makeEngineDescriptor(
  adapter: AREngineAdapter,
  scriptUrl: string,
  chunks: Record<string, string>,
  runtimeDir: string,
  targetJsonUrl: string,
  targetImageUrl: string,
  targetName: string,
): PlayerEngineConfig {
  return {
    adapter: adapter.id,
    name: adapter.name,
    version: adapter.version,
    license: adapter.license,
    trackingMode: adapter.trackingMode,
    scriptUrl,
    chunks,
    runtimeDir,
    capabilities: adapter.capabilities,
    target: {
      jsonUrl: targetJsonUrl,
      imageUrl: targetImageUrl,
      name: targetName,
    },
  }
}

/** Lazy factory for the real 8th Wall session. \n * The registry keeps this as a thin wrapper so the module load does not depend on the engine bundle. */
function eighthWallCreateSession(options: ARSessionOptions): AREngineSession {
  // Web bundlers inline this require; at runtime the adapter module is loaded on demand.
  const {EighthWallSession} = require('./eighthWallAdapter')
  return new EighthWallSession(options)
}

/** Lazy factory for the MindAR skeleton session. */
function mindarCreateSession(options: ARSessionOptions): AREngineSession {
  const {MindARSession} = require('./mindarAdapter')
  return new MindARSession(options)
}

/** Lazy factory for the OpenCV WASM placeholder session. */
function opencvWasmCreateSession(options: ARSessionOptions): AREngineSession {
  const {OpenCVWasmSession} = require('./opencvWasmAdapter')
  return new OpenCVWasmSession(options)
}

/** 8th Wall (open source engine 0.1.0, MIT). Pose-based Image Targets. */
export const eighthWallAdapter: AREngineAdapter = {
  id: '8thwall-oss',
  name: '8th Wall (open source)',
  version: '0.1.0',
  license: 'MIT',
  trackingMode: 'pose',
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
  createSession: eighthWallCreateSession,
}

/** MindAR (MIT, version 1.2.5, image tracking + face tracking).
 * Homography-based Image Targets, Three.js integration.
 *
 * This is a skeleton adapter. The real session uses MindARThree and the
 * onUpdate callback that provides worldMatrix per target. The skeleton here
 * documents the contract and leaves all behaviour unimplemented on purpose:
 * it must not fake detection, coordinates or corners.
 */
export const mindarAdapter: AREngineAdapter = {
  id: 'mindar',
  name: 'MindAR',
  version: '1.2.5',
  license: 'MIT',
  trackingMode: 'homography',
  capabilities: {
    imageTargets: true,
    slam: false,
    face: true,
    sky: false,
    keyRequired: false,
    cloudRequired: false,
    runtimeSmoothing: false,
    targetQualityApi: false,
    cameraInfo: false,
    frameLatency: false,
  },
  createSession: mindarCreateSession,
}

/** OpenCV WASM placeholder (экспериментальный прототип, не реализован).
 * Зарегистрирован так, чтобы админ-панель, лаборатория и документация могли
 * ссылаться на него по одному идентификатору, не вводя фейковых картинок,
 * фейковых углов и фейкового соответствия признаков.
 */
export const opencvWasmAdapter: AREngineAdapter = {
  id: 'opencv-wasm',
  name: 'OpenCV WASM (прототип)',
  version: 'прототип',
  license: 'Apache-2.0 / BSD-3-Clause (зависит от сборки OpenCV)',
  trackingMode: 'homography',
  capabilities: {
    imageTargets: true,
    slam: false,
    face: false,
    sky: false,
    keyRequired: false,
    cloudRequired: false,
    runtimeSmoothing: false,
    targetQualityApi: false,
    cameraInfo: false,
    frameLatency: false,
  },
  createSession: opencvWasmCreateSession,
}

export const engineRegistry: AREngineAdapter[] = [
  eighthWallAdapter,
  mindarAdapter,
  opencvWasmAdapter,
]

export function getAdapterById(id: string): AREngineAdapter | undefined {
  return engineRegistry.find((a) => a.id === id)
}
