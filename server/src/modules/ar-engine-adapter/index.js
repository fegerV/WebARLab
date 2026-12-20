// AR Engine Adapter.
// The player only knows this contract, so the engine can be replaced without
// changes to the API, the admin panel or the lab.
//
// Player config shape:
//   {adapter, version, scriptUrl, chunks: {slam}, runtimeDir, target: {jsonUrl, imageUrl},
//    video: {url}, capabilities: {...}}

const ADAPTERS = {
  '8thwall-oss': {
    id: '8thwall-oss',
    name: '8th Wall (open source, MIT)',
    version: '0.1.0',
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
    // Absolute URL: the engine resolves the chunk URL with `new URL()`.
    scriptUrl: `${origin}${adapter.scriptUrl}`,
    chunks: {slam: `${origin}${adapter.chunks.slam}`},
    runtimeDir: `${origin}${adapter.runtimeDir}`,
    capabilities: adapter.capabilities,
    target: {
      jsonUrl: `/api/ar/${code}/target`,
      imageUrl: `/api/ar/${code}/target-image`,
    },
  }
}
