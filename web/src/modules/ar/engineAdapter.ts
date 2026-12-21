// AR Engine Adapter contract.
// A new engine is added as another adapter that creates a session with the
// same callbacks and the same video layer. The player, the lab and the API do
// not depend on engine internals.
//
// Two kinds of tracking are supported and kept separate:
//   - pose-based: the engine itself reports a 3D pose of the target (8th Wall
//     detail position/rotation/scale, MindAR 4x4 worldMatrix).
//   - homography-based: the engine reports a flat 2D homography from the target
//     plane into the camera frame (experimental OpenCV-WASM-compatible tracker).
// The app never fabricates a 3D pose out of a 2D homography.
import type {
  ARCallbacks,
  ARSessionOptions,
  EngineCapabilities,
  EngineStatus,
  FrameStats,
  ScreenPoint,
  SmoothingSettings,
  TrackingResult,
} from './types'

export interface AREngineSession {
  start(): Promise<void>
  stop(): void
  pause(): void
  resume(): void
  setSmoothing(settings: Partial<SmoothingSettings>): void
  /** Latest engine-specific tracking result (pose or homography). */
  tracking(): TrackingResult | null
}

export interface AREngineAdapter {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly license: string
  readonly trackingMode: 'pose' | 'homography'
  readonly status: EngineStatus
  readonly statusReason: string | null
  readonly capabilities: EngineCapabilities
  createSession(options: ARSessionOptions): AREngineSession
}

export type {
  ARCallbacks,
  AREngineSession as AREngineSessionContract,
  ARSessionOptions as AREngineSessionOptions,
  EngineCapabilities as EngineCapabilitiesContract,
  FrameStats,
  ScreenPoint,
  SmoothingSettings,
  TrackingResult,
}
