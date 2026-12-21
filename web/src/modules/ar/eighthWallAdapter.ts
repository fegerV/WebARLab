// 8th Wall (open source engine 0.1.0, MIT) adapter.
// Only public engine interfaces are used:
//   window.XR8 / XR8.run / XR8.stop / XR8.pause / XR8.resume
//   XR8.GlTextureRenderer.pipelineModule / XR8.Threejs.pipelineModule /
//   XR8.XrController.pipelineModule / XR8.XrController.configure
//   processCpuResult.reality.detectedImages / reality.imagefound|imageupdated|imagelost
import * as THREE from 'three'
import type {AREngineAdapter, AREngineSession} from './engineAdapter'
import type {ARSessionOptions} from './engineAdapter'
import type {FrameStats, ScreenPoint, TargetPose, TrackingResult} from './types'
import {TrackingController} from './trackingController'

type AnyXR8 = any

let enginePromise: Promise<AnyXR8> | null = null

function loadEngine(engine: ARSessionOptions['engine']): Promise<AnyXR8> {
  if (enginePromise) return enginePromise
  enginePromise = new Promise((resolve, reject) => {
    const finish = (xr: AnyXR8) => resolve(xr)
    if ((window as AnyXR8).XR8) {
      finish((window as AnyXR8).XR8)
      return
    }
    window.addEventListener('xrloaded', () => finish((window as AnyXR8).XR8), {once: true})
    const script = document.createElement('script')
    script.src = engine.scriptUrl
    script.async = true
    script.crossOrigin = 'anonymous'
    // The chunk URL must be absolute: the engine resolves it with `new URL()`.
    // Engine resolves preload chunk URLs relative to the document base; make them absolute.
    const absolute = (url: string) => new URL(url, window.location.origin).href
    script.dataset.preloadChunks = `slam: ${absolute(engine.chunks.slam)}`
    script.addEventListener('error', () => reject(new Error('Не удалось загрузить движок AR')))
    document.head.appendChild(script)
    setTimeout(() => {
      if (!(window as AnyXR8).XR8) reject(new Error('Движок AR не запустился за 20 секунд'))
    }, 20000)
  })
  return enginePromise
}

function describeCameraError(error: unknown): string {
  const name = (error as {name?: string})?.name || ''
  const message = (error as {message?: string})?.message || String(error)
  if (!window.isSecureContext) {
    return 'Камера доступна только по HTTPS. Откройте страницу по защищённому адресу.'
  }
  if (name === 'NotAllowedError' || /permission|denied/i.test(message)) {
    return 'Доступ к камере запрещён. Разрешите камеру в настройках браузера и обновите страницу.'
  }
  if (name === 'NotFoundError' || /no.*camera|not found/i.test(message)) {
    return 'Камера не найдена на этом устройстве.'
  }
  if (name === 'NotReadableError' || /could not start|in use/i.test(message)) {
    return 'Камера занята другим приложением. Закройте его и попробуйте снова.'
  }
  if (name === 'OverconstrainedError') {
    return 'Камера не поддерживает запрошенные параметры.'
  }
  return `Не удалось запустить камеру: ${message}`
}

export class EighthWallSession implements AREngineSession {
  private options: ARSessionOptions
  private xr: AnyXR8 = null
  private canvas: HTMLCanvasElement | null = null
  private scene: THREE.Scene | null = null
  private camera: THREE.PerspectiveCamera | null = null
  private group = new THREE.Group()
  private videoMesh: THREE.Mesh | null = null
  private videoTexture: THREE.VideoTexture | null = null
  private controller: TrackingController
  private running = false
  private found = false
  private frameStartAt = 0
  private frameTimes: number[] = []
  private startedAt = 0
  private firstFoundAt: number | null = null
  private lostAt: number | null = null
  private readonly onResize = () => this.resizeCanvas()
  private lastTracking: TrackingResult | null = null

  constructor(options: ARSessionOptions) {
    this.options = options
    this.controller = new TrackingController(options.smoothing)
  }

  async start(): Promise<void> {
    const {engine, target, callbacks} = this.options

    if (!navigator.mediaDevices?.getUserMedia) {
      callbacks?.onError?.(
        window.isSecureContext
          ? 'Браузер не поддерживает доступ к камере.'
          : 'Камера доступна только по HTTPS. Откройте страницу по защищённому адресу.'
      )
      return
    }

    const xr = await loadEngine(engine)
    this.xr = xr
    // The engine's Threejs pipeline module reads the global THREE object.
    ;(window as any).THREE = THREE

    const targetData = await fetch(target.jsonUrl, {credentials: 'same-origin'}).then(async (response) => {
      if (!response.ok) throw new Error('Не удалось загрузить Image Target')
      return response.json()
    })

    // A fresh pipeline for every session.
    xr.stop?.()
    xr.clearCameraPipelineModules?.()
    xr.XrController.configure({
      imageTargetData: [targetData],
      // Image targets do not need SLAM, and SLAM is not part of the open engine.
      disableWorldTracking: true,
    })

    const canvas = document.createElement('canvas')
    canvas.id = 'vportal-canvas'
    canvas.className = 'vp-ar-canvas'
    document.body.appendChild(canvas)
    this.canvas = canvas
    this.resizeCanvas()
    window.addEventListener('resize', this.onResize)
    window.addEventListener('orientationchange', this.onResize)

    xr.addCameraPipelineModules([
      xr.GlTextureRenderer.pipelineModule(),
      xr.Threejs.pipelineModule(),
      xr.XrController.pipelineModule(),
      this.sceneModule(),
    ])

    this.startedAt = performance.now()
    this.firstFoundAt = null
    callbacks?.onCameraStatus?.('requesting')

    try {
      await xr.run({canvas, allowedDevices: xr.XrConfig.device().ANY})
      this.running = true
    } catch (error) {
      callbacks?.onError?.(describeCameraError(error))
      this.stop()
      throw error
    }
  }

  private resizeCanvas() {
    const canvas = this.canvas
    if (!canvas) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(window.innerWidth * dpr)
    canvas.height = Math.round(window.innerHeight * dpr)
    canvas.style.width = '100vw'
    canvas.style.height = '100vh'
  }

  private poseFromDetail(detail: AnyXR8): TargetPose {
    return {
      name: detail.name,
      position: {...detail.position},
      rotation: {...detail.rotation},
      scale: detail.scale ?? 1,
      width: detail.scaledWidth ?? 1,
      height: detail.scaledHeight ?? 1,
    }
  }

  private toTrackingResult(detail: AnyXR8): TrackingResult {
    const pose = this.poseFromDetail(detail)
    return {
      name: pose.name,
      pose: {
        position: pose.position,
        rotation: pose.rotation,
        scale: pose.scale,
      },
      homography: null,
      width: pose.width,
      height: pose.height,
    }
  }

  private sceneModule() {
    const callbacks = this.options.callbacks
    return {
      name: 'vportal-scene',
      onStart: () => {
        const {scene, camera} = this.xr.Threejs.xrScene()
        this.scene = scene
        this.camera = camera
        this.xr.XrController.updateCameraProjectionMatrix({
          origin: camera.position,
          facing: camera.quaternion,
        })

        if (this.videoMesh) this.group.remove(this.videoMesh)
        if (this.options.video) {
          this.videoTexture?.dispose()
          this.videoTexture = new THREE.VideoTexture(this.options.video)
          this.videoTexture.colorSpace = THREE.SRGBColorSpace
          this.videoTexture.minFilter = THREE.LinearFilter
          this.videoTexture.magFilter = THREE.LinearFilter
          this.videoTexture.generateMipmaps = false
          const material = new THREE.MeshBasicMaterial({
            map: this.videoTexture,
            toneMapped: false,
            side: THREE.DoubleSide,
            transparent: false,
          })
          this.videoMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material)
          this.group.add(this.videoMesh)
        }

        this.group.visible = false
        if (!this.group.parent) scene.add(this.group)
      },
      onCameraStatusChange: ({status}: {status: string}) => {
        if (status === 'requesting' || status === 'hasStream' || status === 'hasVideo') {
          callbacks?.onCameraStatus?.(status as 'requesting' | 'hasStream' | 'hasVideo')
        }
        if (status === 'failed') {
          callbacks?.onCameraStatus?.('failed')
          callbacks?.onError?.(describeCameraError({message: 'failed'}))
        }
      },
      onException: (error: unknown) => {
        callbacks?.onError?.(describeCameraError(error))
      },
      listeners: [
        {event: 'reality.imagefound', process: this.handleFound},
        {event: 'reality.imageupdated', process: this.handleUpdated},
        {event: 'reality.imagelost', process: this.handleLost},
      ],
      onUpdate: ({processCpuResult}: AnyXR8) => {
        if (!this.running) return
        this.frameStartAt = performance.now()
        const reality = processCpuResult?.reality
        const images: AnyXR8[] = reality?.detectedImages || []
        const raw = images.find((image) => image.name === this.options.target.name)
        if (!raw) {
          this.group.visible = false
          callbacks?.onCorners?.(null)
          this.lastTracking = null
          this.reportFrame(performance.now())
          return
        }
        callbacks?.onCorners?.(null)
        const tracking: TrackingResult = this.toTrackingResult(raw)
        this.lastTracking = tracking
        const smoothed = this.controller.update(
          {
            name: tracking.name,
            position: tracking.pose?.position ?? {x: 0, y: 0, z: 0},
            rotation: tracking.pose?.rotation ?? {x: 0, y: 0, z: 0, w: 1},
            scale: tracking.pose?.scale ?? 1,
            width: tracking.width,
            height: tracking.height,
          },
          performance.now()
        )
        this.group.position.set(smoothed.position.x, smoothed.position.y, smoothed.position.z)
        this.group.quaternion.set(
          smoothed.rotation.x,
          smoothed.rotation.y,
          smoothed.rotation.z,
          smoothed.rotation.w
        )
        this.group.scale.setScalar(smoothed.scale)
        if (this.videoMesh) this.videoMesh.scale.set(smoothed.width, smoothed.height, 1)
        this.group.visible = true

        const corners = this.projectCorners(smoothed)
        callbacks?.onCorners?.(corners)
        this.reportFrame(performance.now())
      },
      onRender: () => {
        if (this.frameStartAt) {
          const now = performance.now()
          this.frameTimes.push(now - this.frameStartAt)
          if (this.frameTimes.length > 120) this.frameTimes.shift()
          callbacks?.onFrame?.(this.buildStats())
          this.frameStartAt = 0
        }
      },
    }
  }

  private projectCorners(pose: TargetPose): ScreenPoint[] | null {
    const camera = this.camera
    const canvas = this.canvas
    if (!camera || !canvas) return null
    const halfW = pose.width / 2
    const halfH = pose.height / 2
    const points = [
      [-halfW, -halfH],
      [halfW, -halfH],
      [halfW, halfH],
      [-halfW, halfH],
    ]
    const position = new THREE.Vector3(pose.position.x, pose.position.y, pose.position.z)
    const quaternion = new THREE.Quaternion(
      pose.rotation.x,
      pose.rotation.y,
      pose.rotation.z,
      pose.rotation.w
    )
    const width = canvas.clientWidth || window.innerWidth
    const height = canvas.clientHeight || window.innerHeight
    return points.map(([x, y]) => {
      const vector = new THREE.Vector3(x * pose.scale, y * pose.scale, 0)
        .applyQuaternion(quaternion)
        .add(position)
        .project(camera)
      return {
        x: (vector.x * 0.5 + 0.5) * width,
        y: (-vector.y * 0.5 + 0.5) * height,
      }
    })
  }

  private buildStats(): FrameStats {
    const times = this.frameTimes
    const average = times.length ? times.reduce((a, b) => a + b, 0) / times.length : 0
    const sorted = [...times].sort((a, b) => a - b)
    const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0
    return {
      frameTime: average,
      latencyMs: median,
      fps: median > 0 ? Math.min(120, 1000 / median) : 0,
      cameraWidth: null,
      cameraHeight: null,
    }
  }

  private reportFrame(_now: number) {
    // FPS and latency are reported from onRender, where a frame is complete.
  }

  private handleFound = (detail: AnyXR8) => {
    this.found = true
    if (this.firstFoundAt === null) this.firstFoundAt = performance.now()
    this.lastTracking = this.toTrackingResult(detail)
    this.options.callbacks?.onTargetFound?.(this.lastTracking)
  }

  private handleUpdated = (detail: AnyXR8) => {
    this.lastTracking = this.toTrackingResult(detail)
    this.options.callbacks?.onTargetUpdated?.(this.lastTracking)
  }

  private handleLost = () => {
    this.found = false
    this.lostAt = performance.now()
    this.controller.reset()
    if (this.videoMesh) this.videoMesh.visible = true
    this.lastTracking = null
    this.options.callbacks?.onTargetLost?.()
  }

  /** Milliseconds from start() to the first image match, or null. */
  firstRecognitionMs(): number | null {
    if (this.firstFoundAt === null) return null
    return Math.round(this.firstFoundAt - this.startedAt)
  }

  lastLostAt(): number | null {
    return this.lostAt
  }

  setSmoothing(settings: {positionCutoff?: number; positionBeta?: number; rotationSmoothing?: number; scaleSmoothing?: number}) {
    this.controller.setSettings(settings)
  }

  tracking(): TrackingResult | null {
    return this.lastTracking
  }

  pause() {
    this.running = false
    this.xr?.pause?.()
  }

  resume() {
    this.running = true
    this.xr?.resume?.()
  }

  stop() {
    this.running = false
    window.removeEventListener('resize', this.onResize)
    window.removeEventListener('orientationchange', this.onResize)
    try {
      this.xr?.stop?.()
    } catch {
      // Engine already stopped.
    }
    this.videoTexture?.dispose()
    this.videoTexture = null
    if (this.videoMesh) {
      this.group.remove(this.videoMesh)
      this.videoMesh.geometry.dispose()
      ;(this.videoMesh.material as THREE.Material).dispose()
      this.videoMesh = null
    }
    this.canvas?.remove()
    this.canvas = null
    this.found = false
    this.lastTracking = null
  }
}

export const eighthWallAdapter: AREngineAdapter = {
  id: '8thwall-oss',
  name: '8th Wall (open source)',
  version: '0.1.0',
  license: 'MIT',
  trackingMode: 'pose',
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
  createSession: (options: ARSessionOptions) => new EighthWallSession(options),
}
