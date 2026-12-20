export interface ProjectQuality {
  score: number
  parts: Record<string, number>
  metrics: Record<string, number>
  advice: string[]
  note: string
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
  views: number
  arUrl: string
  labUrl: string
  qrUrl: string
  createdAt: number
  updatedAt: number
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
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
    try {
      const data = await response.json()
      if (data?.message) message = data.message
    } catch {
      // Keep the default message.
    }
    throw new ApiError(message, response.status)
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
  deleteProject: (id: number) => request<{ok: boolean}>(`/api/projects/${id}`, {method: 'DELETE'}),
  arConfig: (code: string) => request<import('../modules/ar/types').ArProjectConfig>(`/api/ar/${code}`),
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
