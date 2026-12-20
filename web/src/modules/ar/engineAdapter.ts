// AR Engine Adapter contract.
// A new engine (or a different build) is added as another adapter that creates a
// session with the same callbacks and the same three.js video layer. The player,
// the lab and the API do not depend on the engine internals.
import type {ARSessionOptions} from './types'

export interface AREngineSession {
  start(): Promise<void>
  stop(): void
  pause(): void
  resume(): void
  setSmoothing(settings: Partial<import('./types').SmoothingSettings>): void
}

export interface AREngineAdapter {
  readonly id: string
  readonly name: string
  createSession(options: ARSessionOptions): AREngineSession
}
