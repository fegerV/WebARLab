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
  frameTime: number
  latencyMs: number | null
  fps: number
  cameraWidth: number | null
  cameraHeight: number | null
}

export interface PlayerEngineConfig {
  adapter: string
  name: string
  version: string
  license?: string
  trackingMode?: 'pose' | 'homography'
  scriptUrl: string
  chunks: Record<string, string>
  runtimeDir: string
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
  target?: {jsonUrl: string; imageUrl: string; name: string}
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
  }
  engine: PlayerEngineConfig
  target: {jsonUrl: string; imageUrl: string; name: string}
  video: {url: string; width: number | null; height: number | null; duration: number | null}
}

export interface SmoothingSettings {
  /** One Euro filter minimum cutoff in Hz. Lower = smoother, more lag. */
  positionCutoff: number
  /** One Euro speed coefficient. Higher = less lag during fast moves. */
  positionBeta: number
  /** Quaternion smoothing factor 0..1. Higher = smoother. */
  rotationSmoothing: number
  /** Scale smoothing factor 0..1. */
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
  target: {jsonUrl: string; imageUrl: string; name: string}
  video?: HTMLVideoElement | null
  smoothing?: SmoothingSettings
  callbacks?: ARCallbacks
}

/** Diagnostics helper: current snapshot of the lab session. */
export type DiagnosticsSnapshot = import('../diagnostics/metrics').DiagnosticsSnapshot

export interface TrackingResult {
  name: string
  pose: Vec3AndQuat | null
  homography: number[] | null
  width: number
  height: number
}

/** Placeholder id for a future OpenCV WASM adapter.
 * The real adapter is implemented separately and registers itself in the engine registry.
 * This constant only exists so the registry, the player config types and the docs can
 * refer to the same identifier without inventing fake behaviour or fake coordinates.
 */
export const OPENCV_WASM_ADAPTER_ID = 'opencv-wasm'
