// 8th Wall (open source engine 0.1.0, MIT) adapter.
// Only public engine interfaces are used:
//   window.XR8 / XR8.run / XR8.stop / XR8.pause / XR8.resume
//   XR8.GlTextureRenderer.pipelineModule / XR8.Threejs.pipelineModule /
//   XR8.XrController.pipelineModule / XR8.XrController.configure
//   processCpuResult.reality.detectedImages / reality.imagefound|imageupdated|imagelost
import * as THREE from 'three'
import type {AREngineSession} from './engineAdapter'
import type {ARSessionOptions} from './types'
import type {FrameStats, ScreenPoint, TargetPose, TrackingResult} from './types'
import {TrackingController} from './trackingController'
import {describeCameraError} from './cameraError'

export {describeCameraError}

type AnyXR8 = any

const enginePromises = new Map<string, Promise<AnyXR8>>()

function loadEngine(scriptUrl: string, chunks: Record<string, string> = {}): Promise<AnyXR8> {
  const cached = enginePromises.get(scriptUrl)
  if (cached) return cached
  const promise = new Promise<AnyXR8>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (error: Error | null, xr?: AnyXR8) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (error) {
        enginePromises.delete(scriptUrl)
        reject(error)
      } else {
        resolve(xr as AnyXR8)
      }
    }
    // XrController lives in the "slam" chunk (xr-tracking.js); the engine
    // initializes it from the script's data-preload-chunks attribute.
    const finishWhenReady = async (xr: AnyXR8) => {
      if (!xr) {
        finish(new Error('Движок AR не инициализирован'))
        return
      }
      try {
        if (!xr.XrController && chunks?.slam) {
          await xr.loadChunk({name: 'slam', url: chunks.slam})
        }
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
        return
      }
      finish(null, xr)
    }
    if ((window as AnyXR8).XR8?.XrController) {
      finish(null, (window as AnyXR8).XR8)
      return
    }
    timer = setTimeout(() => {
      finish(new Error('Движок AR не запустился за 20 секунд'))
    }, 20000)
    // XrController is ready only after the engine finishes loading its modules;
    // the engine signals this with the `xrloaded` event.
    window.addEventListener('xrloaded', () => void finishWhenReady((window as AnyXR8).XR8), {once: true})
    const script = document.createElement('script')
    script.src = scriptUrl
    script.async = true
    const entries = Object.entries(chunks || {})
    if (entries.length) {
      script.dataset.preloadChunks = entries.map(([name, url]) => `${name}:${url}`).join(',')
    }
    script.addEventListener('error', () => {
      script.remove()
      finish(new Error('Не удалось загрузить движок AR'))
    })
    script.addEventListener('load', () => {
      if ((window as AnyXR8).XR8?.XrController) finish(null, (window as AnyXR8).XR8)
    })
    document.head.appendChild(script)
  })
  enginePromises.set(scriptUrl, promise)
  return promise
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
  private starting = false
  private found = false
  private frameStartAt = 0
  private frameTimes: number[] = []
  private startedAt = 0
  private firstFoundAt: number | null = null
  private lostAt: number | null = null
  private readonly onResize = () => this.resizeCanvas()
  private lastTracking: TrackingResult | null = null
  private callbacks: NonNullable<ARSessionOptions['callbacks']>

  constructor(options: ARSessionOptions) {
    this.options = options
    this.controller = new TrackingController(options.smoothing)
    this.callbacks = options.callbacks || {}
  }

  async start(): Promise<void> {
    if (this.running || this.starting) return
    this.starting = true
    const {engine, target, callbacks} = this.options

    if (!navigator.mediaDevices?.getUserMedia) {
      this.starting = false
      callbacks?.onError?.(
        window.isSecureContext
          ? 'Браузер не поддерживает доступ к камере.'
          : 'Камера доступна только по HTTPS. Откройте страницу по защищённому адресу.'
      )
      throw new Error('getUserMedia is not supported')
    }
    if (!engine.scriptUrl) {
      this.starting = false
      callbacks?.onError?.('Не задан URL локального движка 8th Wall')
      throw new Error('Missing engine script URL')
    }

    try {
      const xr = await loadEngine(engine.scriptUrl, engine.chunks)
      this.xr = xr
      // The engine's Threejs pipeline module reads the global THREE object.
      ;(window as any).THREE = THREE

      const response = await fetch(target.jsonUrl, {credentials: 'same-origin'})
      if (!response.ok) throw new Error('Не удалось загрузить Image Target')
      const targetData = await response.json()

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
      this.lostAt = null
      this.found = false
      this.frameTimes = []
      callbacks?.onCameraStatus?.('requesting')

      await xr.run({canvas, allowedDevices: xr.XrConfig.device().ANY})
      this.running = true
    } catch (error) {
      const message = describeCameraError(error)
      callbacks?.onCameraStatus?.('failed')
      callbacks?.onError?.(message)
      this.stop()
      throw error instanceof Error ? error : new Error(message)
    } finally {
      this.starting = false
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
    const callbacks = this.callbacks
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
          callbacks?.onError?.('Не удалось получить доступ к камере. Проверьте разрешение и HTTPS.')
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
          if (this.found) this.handleLost()
          return
        }
        const tracking: TrackingResult = this.toTrackingResult(raw)
        this.lastTracking = tracking
        if (!this.found) this.handleFound(raw)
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
      // 8th Wall 0.1.0 exposes neither internal latency, tracker frequency nor
      // camera resolution. Do not invent them.
      latencyMs: null,
      fps: median > 0 ? Math.min(120, 1000 / median) : 0,
      trackerFps: null,
      cameraWidth: null,
      cameraHeight: null,
    }
  }

  private handleFound = (detail: AnyXR8) => {
    if (this.found) {
      this.handleUpdated(detail)
      return
    }
    this.found = true
    if (this.firstFoundAt === null) this.firstFoundAt = performance.now()
    const result = this.toTrackingResult(detail)
    this.lastTracking = result
    this.callbacks.onTargetFound?.(result)
  }

  private handleUpdated = (detail: AnyXR8) => {
    const result = this.toTrackingResult(detail)
    this.lastTracking = result
    this.callbacks.onTargetUpdated?.(result)
  }

  private handleLost = () => {
    if (!this.found && this.lastTracking === null) return
    this.found = false
    this.lostAt = performance.now()
    this.controller.reset()
    this.group.visible = false
    this.lastTracking = null
    this.callbacks.onCorners?.(null)
    this.callbacks.onTargetLost?.()
  }

  /** Milliseconds from start() to the first image match, or null. */
  firstRecognitionMs(): number | null {
    if (this.firstFoundAt === null) return null
    return Math.round(this.firstFoundAt - this.startedAt)
  }

  lastLostAt(): number | null {
    return this.lostAt
  }

  setSmoothing(settings: Partial<{positionCutoff: number; positionBeta: number; rotationSmoothing: number; scaleSmoothing: number}>) {
    this.controller.setSettings(settings)
  }

  tracking(): TrackingResult | null {
    return this.lastTracking
  }

  pause() {
    if (!this.running) return
    this.running = false
    try {
      this.xr?.pause?.()
    } catch {
      // Engine already paused.
    }
  }

  resume() {
    if (this.running || !this.xr) return
    this.running = true
    try {
      this.xr?.resume?.()
    } catch {
      // Engine already running.
    }
  }

  stop() {
    this.running = false
    this.starting = false
    window.removeEventListener('resize', this.onResize)
    window.removeEventListener('orientationchange', this.onResize)
    try {
      this.xr?.stop?.()
    } catch {
      // Engine already stopped.
    }
    try {
      this.xr?.clearCameraPipelineModules?.()
    } catch {
      // Not supported by the current build.
    }
    this.videoTexture?.dispose()
    this.videoTexture = null
    if (this.videoMesh) {
      this.group.remove(this.videoMesh)
      this.videoMesh.geometry.dispose()
      ;(this.videoMesh.material as THREE.Material).dispose()
      this.videoMesh = null
    }
    if (this.group.parent) this.group.parent.remove(this.group)
    this.scene = null
    this.camera = null
    this.canvas?.remove()
    this.canvas = null
    this.found = false
    this.lastTracking = null
    this.frameStartAt = 0
    this.controller.reset()
  }
}
