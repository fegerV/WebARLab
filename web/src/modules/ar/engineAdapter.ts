// AR Engine Adapter contract.
// A new engine (or a different build) is added as another adapter that creates a
// session with the same callbacks and the same three.js video layer. The player,
// the lab and the API do not depend on the engine internals.
//
// Two kinds of tracking are supported:
//   - pose-based: the engine reports a full 3D pose of the target (position,
//     rotation, scale). 8th Wall uses this mode.
//   - homography-based: the engine reports a flat homography from the target
//     plane into the camera frame, and the target size. MindAR and an OpenCV
//     prototype use this mode.
//
// The player does not require every engine to fake one representation with the
// other. When a result is available in only one form, the player uses that form
// and keeps the visual behaviour identical.

import type {ScreenPoint, FrameStats, SmoothingSettings} from './types'

export interface TargetCorners {
  /** Image corners in CSS pixels on the canvas. Null when the target is not visible. */
  points: ScreenPoint[] | null
  /** When available, a flat homography from the target plane to the camera frame.
   * Pose-based engines can leave this null.
   */
  homography: number[] | null
}

/** Shared shape for a pose or for a homography-backed approximation.
 * Pose-based engines fill this; homography-based engines may leave it null. */
export interface Vec3AndQuat {
  position: {x: number; y: number; z: number}
  rotation: {x: number; y: number; z: number; w: number}
  scale: number
}

export interface AREngineSession {
  start(): Promise<void>
  stop(): void
  pause(): void
  resume(): void
  setSmoothing(settings: Partial<SmoothingSettings>): void
  /** Engine-specific tracking result, updated by the engine or the session.
   * Pose-based engines fill pose; homography-based engines fill homography.
   */
  tracking(): import('./types').TrackingResult | null
}

export interface EngineCapabilities {
  /** Image Target tracking is available. */
  imageTargets: boolean
  /** SLAM / world tracking is available. */
  slam: boolean
  /** Face tracking is available. */
  face: boolean
  /** Sky segmentation is available. */
  sky: boolean
  /** A license or key is required to run the engine. */
  keyRequired: boolean
  /** A cloud service is required at runtime. */
  cloudRequired: boolean
  /** The engine exposes its own runtime smoothing. */
  runtimeSmoothing: boolean
  /** The engine provides an image-target quality API. */
  targetQualityApi: boolean
  /** The engine can report camera resolution. */
  cameraInfo: boolean
  /** The engine can report per-frame processing latency. */
  frameLatency: boolean
}

export interface AREngineAdapter {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly license: string
  readonly trackingMode: 'pose' | 'homography'
  readonly capabilities: EngineCapabilities
  createSession(options: ARSessionOptions): AREngineSession
}

export interface ARSessionOptions {
  engine: import('./types').PlayerEngineConfig
  target: {jsonUrl: string; imageUrl: string; name: string}
  video?: HTMLVideoElement | null
  smoothing?: SmoothingSettings
  callbacks?: import('./types').ARCallbacks
}

export interface ARCallbacks {
  onCameraStatus?: (status: import('./types').CameraStatus) => void
  onTargetFound?: (result: import('./types').TrackingResult) => void
  onTargetUpdated?: (result: import('./types').TrackingResult) => void
  onTargetLost?: () => void
  onFrame?: (stats: FrameStats) => void
  onCorners?: (corners: ScreenPoint[] | null) => void
  onError?: (message: string) => void
  onEngineLog?: (message: string) => void
}
