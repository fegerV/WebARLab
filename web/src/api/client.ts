export interface ProjectQuality {
  score: number
  parts: Record<string, number>
  metrics: Record<string, number>
  advice: string[]
  note: string
}

export interface EngineTarget {
  engineId: string
  engineName: string
  engineVersion: string
  compilerVersion: string | null
  format: string | null
  status: 'ready' | 'compiling' | 'error'
  error: string | null
  checksum: string | null
  sourceImageHash: string | null
  meta: Record<string, unknown> | null
  fileUrl: string | null
  createdAt: number
  updatedAt: number
}

export interface EngineInfo {
  id: string
  name: string
  version: string
  license: string
  trackingMode: 'pose' | 'homography'
  description: string
  targetFormat: string
  targetExtension: string
  compileMode: 'server' | 'client'
  scriptUrl: string | null
  compilerUrl?: string | null
  chunks: Record<string, string>
  runtimeDir: string
  compilerVersion: string
  capabilities: {
    imageTargets: boolean
    slam: boolean
    face: boolean
    sky: boolean
    keyRequired: boolean
    cloudRequired: boolean
    runtimeSmoothing: boolean
    targetQualityApi: boolean
    cameraInfo: boolean
    frameLatency: boolean
  }
  status: 'ready' | 'experimental' | 'unavailable'
  statusReason: string | null
}

export interface Project {
  id: number
  code: string
  title: string
  description: string
  status: 'draft' | 'compiling' | 'ready' | 'error'
  progress: number
  stage: string
  error: string | null
  quality: ProjectQuality | null
  image: {url: string; width: number | null; height: number | null} | null
  video: {
    url: string
    width: number | null
    height: number | null
    duration: number | null
    transcoded: boolean
    warning: string | null
  } | null
  soundDefault: boolean
  centerFallbackDefault: boolean
  defaultEngine: string
  targets: EngineTarget[]
  views: number
  arUrl: string
  labUrl: string
  qrUrl: string
  createdAt: number
  updatedAt: number
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message)
  }
}

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init.body && !(init.body instanceof FormData) ? {'content-type': 'application/json'} : {}),
      ...(init.headers || {}),
    },
  })
  if (!response.ok) {
    let message = `Ошибка ${response.status}`
    let code: string | undefined
    try {
      const data = await response.json()
      if (data?.message) message = data.message
      if (typeof data?.code === 'string') code = data.code
    } catch {
      // Keep the default message.
    }
    throw new ApiError(message, response.status, code)
  }
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

export const api = {
  status: () => request<{hasAdmin: boolean}>('/api/admin/status'),
  login: (username: string, password: string) =>
    request<{username: string}>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({username, password}),
    }),
  logout: () => request<{ok: boolean}>('/api/auth/logout', {method: 'POST'}),
  me: () => request<{username: string}>('/api/auth/me'),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ok: boolean; username: string}>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({currentPassword, newPassword}),
    }),
  engines: () => request<{engines: EngineInfo[]}>('/api/engines'),
  projects: () => request<{projects: Project[]}>('/api/projects'),
  project: (id: number) => request<{project: Project}>(`/api/projects/${id}`),
  createProject: (form: FormData) =>
    request<{project: Project}>('/api/projects', {method: 'POST', body: form}),
  updateProject: (id: number, body: Record<string, unknown>) =>
    request<{project: Project}>(`/api/projects/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  recompile: (id: number) =>
    request<{project: Project}>(`/api/projects/${id}/recompile`, {method: 'POST'}),
  targets: (id: number) =>
    request<{targets: EngineTarget[]}>(`/api/projects/${id}/targets`),
  compileTarget: (id: number, engine: string) =>
    request<{project: Project}>(`/api/projects/${id}/targets/${encodeURIComponent(engine)}/compile`, {
      method: 'POST',
    }),
  compileAll: (id: number) =>
    request<{queued: string[]; skipped: {engineId: string; reason: string | null; clientCompile?: boolean}[]; project: Project}>(
      `/api/projects/${id}/targets/compile-all`,
      {method: 'POST'}
    ),
  uploadMind: (id: number, buffer: ArrayBuffer, width?: number | null, height?: number | null) => {
    const query = new URLSearchParams()
    if (width) query.set('width', String(width))
    if (height) query.set('height', String(height))
    const suffix = query.toString() ? `?${query.toString()}` : ''
    return request<{project: Project}>(`/api/projects/${id}/targets/mindar${suffix}`, {
      method: 'PUT',
      body: buffer,
      headers: {'content-type': 'application/octet-stream'},
    })
  },
  deleteProject: (id: number) => request<{ok: boolean}>(`/api/projects/${id}`, {method: 'DELETE'}),
  arConfig: (code: string, engine?: string) => {
    const query = engine ? `?engine=${encodeURIComponent(engine)}` : ''
    return request<import('../modules/ar/types').ArProjectConfig>(`/api/ar/${encodeURIComponent(code)}${query}`)
  },
  countView: (code: string) => request<{ok: boolean}>(`/api/ar/${code}/view`, {method: 'POST'}),
}

export function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatDuration(seconds: number | null): string {
  if (!seconds) return '—'
  const total = Math.round(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

export function formatMs(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'недоступно'
  return value >= 1000 ? `${(value / 1000).toFixed(2)} с` : `${Math.round(value)} мс`
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б'
  if (bytes < 1024) return `${bytes} Б`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`
  return `${(bytes / 1024 / 1024).toFixed(2)} МБ`
}
