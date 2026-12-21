export interface Vec3 {
  x: number
  y: number
  z: number
}

export interface Quat {
  x: number
  y: number
  z: number
  w: number
}

export interface Vec3AndQuat {
  position: Vec3
  rotation: Quat
  scale: number
}

export interface TargetPose {
  name: string
  position: Vec3
  rotation: Quat
  scale: number
  width: number
  height: number
}

export interface ScreenPoint {
  x: number
  y: number
}

export interface FrameStats {
  /** Average display frame interval in ms (requestAnimationFrame / render loop). */
  frameTime: number
  /** Tracker processing latency in ms when the engine or adapter can measure it. */
  latencyMs: number | null
  /** Display / render FPS (not tracker frequency). */
  fps: number
  /** Tracker updates per second when measurable, otherwise null. */
  trackerFps: number | null
  /** Real camera frame resolution when exposed by the engine or MediaStream. */
  cameraWidth: number | null
  cameraHeight: number | null
}

export type EngineStatus = 'ready' | 'experimental' | 'unavailable'

export interface EngineCapabilities {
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

export interface PlayerEngineConfig {
  id: string
  adapter: string
  name: string
  version: string
  license?: string
  trackingMode?: 'pose' | 'homography'
  status?: EngineStatus
  description?: string
  targetFormat?: string
  compileMode?: 'server' | 'client'
  scriptUrl: string | null
  compilerUrl?: string | null
  chunks: Record<string, string>
  runtimeDir: string
  capabilities: EngineCapabilities
  target?: {
    jsonUrl: string
    url?: string
    imageUrl: string
    name: string
    format?: string
    width?: number | null
    height?: number | null
  }
}

export interface ArProjectConfig {
  project: {
    code: string
    title: string
    description: string
    targetName: string
    image: {url: string; width: number | null; height: number | null}
    soundDefault: boolean
    centerFallbackDefault: boolean
    defaultEngine?: string
  }
  engine: PlayerEngineConfig
  target: {
    jsonUrl: string
    url?: string
    imageUrl: string
    name: string
    format?: string
    width?: number | null
    height?: number | null
    checksum?: string | null
  }
  video: {url: string; width: number | null; height: number | null; duration: number | null}
}

export interface SmoothingSettings {
  /** One Euro filter minimum cutoff in Hz. Lower = smoother, more lag. */
  positionCutoff: number
  /** One Euro speed coefficient. Higher = less lag during fast moves. */
  positionBeta: number
  /** Rotation / matrix smoothing factor 0..1. Higher = smoother. */
  rotationSmoothing: number
  /** Scale / corner smoothing factor 0..1. */
  scaleSmoothing: number
}

export const DEFAULT_SMOOTHING: SmoothingSettings = {
  positionCutoff: 1.6,
  positionBeta: 0.05,
  rotationSmoothing: 0.55,
  scaleSmoothing: 0.7,
}

export type CameraStatus = 'requesting' | 'hasStream' | 'hasVideo' | 'failed'

export interface ARCallbacks {
  onCameraStatus?: (status: CameraStatus) => void
  onTargetFound?: (result: TrackingResult) => void
  onTargetUpdated?: (result: TrackingResult) => void
  onTargetLost?: () => void
  onFrame?: (stats: FrameStats) => void
  onCorners?: (corners: ScreenPoint[] | null) => void
  onError?: (message: string) => void
  onEngineLog?: (message: string) => void
}

export interface ARSessionOptions {
  engine: PlayerEngineConfig
  target: {
    jsonUrl: string
    url?: string
    imageUrl: string
    name: string
    format?: string
    width?: number | null
    height?: number | null
  }
  video?: HTMLVideoElement | null
  smoothing?: SmoothingSettings
  callbacks?: ARCallbacks
}

/** Diagnostics helper: current snapshot of the lab session. */
export type DiagnosticsSnapshot = import('../diagnostics/metrics').DiagnosticsSnapshot

export interface TrackingResult {
  name: string
  /** 3D pose when the engine itself provides a pose or 4x4 world matrix. */
  pose: Vec3AndQuat | null
  /** 2D homography (3x3, row-major) when the engine is homography-based. */
  homography: number[] | null
  width: number
  height: number
}

export const OPENCV_WASM_ADAPTER_ID = 'opencv-wasm'
