// AR Engine Adapter.
// The player only knows this contract, so the engine can be replaced without
// changes to the API, the admin panel or the lab.
//
// Player config shape:
//   {adapter, version, license, trackingMode, scriptUrl, chunks, runtimeDir,
//    capabilities, target:{jsonUrl, imageUrl}}
//
// Two tracking modes are supported:
//   - pose: full 3D pose of the target (8th Wall).
//   - homography: flat target pose / 4x4 world matrix from the camera
//     (MindAR, and future OpenCV WASM prototype).

const ADAPTERS = {
  '8thwall-oss': {
    id: '8thwall-oss',
    name: '8th Wall (open source, MIT)',
    version: '0.1.0',
    license: 'MIT',
    trackingMode: 'pose',
    scriptUrl: '/external/xr.js',
    chunks: {slam: '/external/xr-tracking.js'},
    runtimeDir: '/external/',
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
    name: 'MindAR (MIT, image tracking)',
    version: '1.2.5',
    license: 'MIT',
    trackingMode: 'homography',
    scriptUrl: '/external/mindar-image-three.prod.js',
    chunks: {},
    runtimeDir: '/external/mindar/',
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
  },
  opencvWasm: {
    id: 'opencv-wasm',
    name: 'OpenCV WASM (экспериментальный прототип)',
    version: 'прототип',
    license: 'Apache-2.0 / BSD-3-Clause (зависит от сборки OpenCV)',
    trackingMode: 'homography',
    scriptUrl: '/external/opencv/opencv.js',
    chunks: {},
    runtimeDir: '/external/opencv/',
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
  },
}

export function getAdapter(id) {
  return ADAPTERS[id] || null
}

export function listAdapters() {
  return Object.values(ADAPTERS)
}

export function playerConfig({adapterId, code, origin}) {
  const adapter = getAdapter(adapterId)
  if (!adapter) throw new Error(`Неизвестный AR-адаптер: ${adapterId}`)
  return {
    adapter: adapter.id,
    name: adapter.name,
    version: adapter.version,
    license: adapter.license,
    trackingMode: adapter.trackingMode,
    // Absolute URL: the engine resolves the chunk URL with `new URL()`.
    scriptUrl: `${origin}${adapter.scriptUrl}`,
    chunks: adapter.chunks,
    runtimeDir: `${origin}${adapter.runtimeDir}`,
    capabilities: adapter.capabilities,
    target: {
      jsonUrl: `/api/ar/${code}/target`,
      imageUrl: `/api/ar/${code}/target-image`,
    },
  }
}
