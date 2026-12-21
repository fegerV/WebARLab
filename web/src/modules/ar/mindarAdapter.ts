// MindAR skeleton adapter (MIT, version 1.2.5, image tracking).
//
// This adapter exists so the registry, the player and the lab know that MindAR
// is available, what it offers and how it would be plugged in. It does not
// implement fake detection, corners, homography or a working session. That
// happens later, once the real MindAR runtime is loaded locally.
//
// Real API surface we rely on for the next step (documented from
// github.com/hiukim/mind-ar-js):
//   - script: mindar-image-three.prod.js (Three.js integration)
//   - compiler: new window.MINDAR.Compiler().compileImageTargets(images, cb)
//              .exportData() -> ArrayBuffer (.mind file)
//   - scene: new MindARThree({container, imageTargetSrc: '<target>.mind'})
//   - anchor: mindarThree.addAnchor(targetIndex)
//   - updates: onUpdate(({type, targetIndex, worldMatrix}) => ...)
//              where worldMatrix is a 4x4 column-major matrix of the target
//              relative to the camera, or null when the target is lost
//   - lifecycle: mindarThree.start(), mindarThree.stop(),
//                mindarThree.renderer, mindarThree.scene, mindarThree.camera
//
// MindAR provides the 4x4 world matrix of the target (it describes this as
// target pose relative to the camera). For the lab, we treat that as a
// homography-based result: the flat pose of the target plane in the camera
// frame, plus the target size from the compiled .mind.
//
// The current skeleton stores the options, exposes the contract, and returns
// empty tracking results. No real AR session is created.

import type {AREngineSession} from './engineAdapter'
import type {ARSessionOptions} from './engineAdapter'
import type {TrackingResult} from './types'

type MindARThree = {
  start: () => Promise<void>
  stop: () => void
  addAnchor: (targetIndex: number) => {
    group: ThreeApi['Group']
    onTargetFound: (() => void) | null
    onTargetLost: (() => void) | null
    onTargetUpdate: (() => void) | null
    visible: boolean
    targetIndex: number
    css: boolean
  }
  renderer: ThreeApi['WebGLRenderer']
  scene: ThreeApi['Scene']
  camera: ThreeApi['PerspectiveCamera']
  resize: () => void
  container: HTMLElement
  video: HTMLVideoElement | null
} & Record<string, unknown>

type ThreeApi = typeof import('three')

export class MindARSession implements AREngineSession {
  private options: ARSessionOptions
  private mindar: MindARThree | null = null
  private anchor: {group: ThreeApi['Group']; targetIndex: number} | null = null
  private running = false
  private trackingResult: TrackingResult | null = null
  private readonly onResize: () => void
  private readonly targetName: string
  /** Marker size from the compiled .mind target. The real adapter sets these
   *  from MindARThree.addImageTargets() / the .mind metadata. The skeleton
   *  starts with unit size and records a clear note when the real values
   *  are not available.
   */
  markerWidth = 1
  markerHeight = 1

  constructor(options: ARSessionOptions) {
    this.options = options
    this.targetName = options.target.name
    this.onResize = () => {
      this.mindar?.resize()
    }
  }

  async start(): Promise<void> {
    // Real implementation will:
    //   1. load mindar-image-three.prod.js from options.engine.scriptUrl
    //   2. fetch and instantiate the compiled .mind target
    //   3. create MindARThree with options.engine.target.jsonUrl
    //   4. add an anchor for target index 0
    //   5. wire onUpdate to convert worldMatrix into TrackingResult
    //   6. start the session
    //
    // This skeleton does not do any of that. It only records that start was
    // requested and throws a clear message so the contract can be tested first.
    throw new Error(
      'MindAR session is not implemented yet. Load mindar-image-three.prod.js ' +
        'locally and wire MindARThree.start() with the compiled .mind target.'
    )
  }

  stop(): void {
    this.running = false
    this.mindar?.stop()
    this.mindar = null
    this.anchor = null
    this.trackingResult = null
    window.removeEventListener('resize', this.onResize)
  }

  pause(): void {
    // MindAR does not expose a public pause/resume on the Three.js wrapper
    // in the current interface we reviewed. A real session can stop the
    // camera stream here and resume it in resume().
    this.running = false
    this.mindar?.stop()
  }

  resume(): void {
    this.running = true
    // Real session: restart camera and AR processing here.
  }

  setSmoothing(_settings: Record<string, unknown>): void {
    // MindAR already applies a One Euro filter internally in controller.js.
    // The app-side smoothing layer can be tuned separately via the lab.
  }

  tracking(): TrackingResult | null {
    return this.trackingResult
  }

  private worldMatrixToHomography(worldMatrix: number[]): number[] {
    // MindAR reports a 4x4 column-major world matrix of the target relative
    // to the camera. For a flat image target, the 3x3 linear part of that
    // matrix is a valid homography from the target plane into the camera
    // frame once we drop the projection component.
    //
    // This helper is a placeholder: a real adapter would decide which 3x3
    // slice represents the target-plane homography for this engine and would
    // return it here. The skeleton does not invent a homography.
    return worldMatrix.slice(0, 9)
  }

  private attachUpdateHandler() {
    // Real implementation:
    //   this.anchor = this.mindar.addAnchor(0)
    //   this.anchor.onTargetUpdate = () => {
    //     const matrix = latestWorldMatrixForTargetIndex0
    //     if (matrix === null) {
    //       this.trackingResult = {name, pose: null, homography: null, width, height}
    //       return
    //     }
    //     this.trackingResult = {
    //       name,
    //       pose: null,
    //       homography: this.worldMatrixToHomography(matrix),
    //       width: markerWidth,
    //       height: markerHeight,
    //     }
    //   }
    //
    // Placeholder: no real handler is attached.
    const group = {} as ThreeApi['Group']
    this.anchor = {group, targetIndex: 0}
  }
}
