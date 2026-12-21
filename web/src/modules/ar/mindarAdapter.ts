// MindAR 1.2.5 (MIT) image tracking adapter.
//
// Uses the real MindARThree runtime served locally from
// /external/mindar/mindar-image-three.prod.js and a compiled .mind target.
// MindARThree requests the camera, runs the MindAR controller and provides a
// 4x4 worldMatrix of the target plane relative to the camera. The adapter does
// not invent a pose or homography: it decomposes the engine-provided matrix
// and projects the target plane corners through the MindAR camera.
import * as THREE from 'three'
import {CSS3DRenderer, CSS3DObject} from 'three/examples/jsm/renderers/CSS3DRenderer.js'
import type {AREngineSession} from './engineAdapter'
import type {ARSessionOptions} from './types'
import type {FrameStats, ScreenPoint, SmoothingSettings, TrackingResult} from './types'

type AnyMind = any

const scriptPromises = new Map<string, Promise<void>>()

function loadScript(url: string): Promise<void> {
  const cached = scriptPromises.get(url)
  if (cached) return cached
  const promise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[data-vportal-src="${url}"]`)
    if (existing) {
      resolve()
      return
    }
    const script = document.createElement('script')
    script.src = url
    script.async = true
    script.dataset.vportalSrc = url
    script.addEventListener('load', () => resolve())
    script.addEventListener('error', () => {
      script.remove()
      scriptPromises.delete(url)
      reject(new Error('Не удалось загрузить локальный runtime MindAR'))
    })
    document.head.appendChild(script)
  })
  scriptPromises.set(url, promise)
  return promise
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

/** Map app smoothing settings to MindAR One Euro filter parameters. */
export function mindarFilterParams(settings: SmoothingSettings) {
  return {
    filterMinCF: clamp(settings.positionCutoff * 0.01, 0.0001, 0.5),
    filterBeta: clamp(settings.positionBeta * 2000, 0.001, 2000),
  }
}

export class MindARSession implements AREngineSession {
  private options: ARSessionOptions
  private callbacks: NonNullable<ARSessionOptions['callbacks']>
  private container: HTMLDivElement | null = null
  private mindar: AnyMind = null
  private anchor: AnyMind = null
  private videoMesh: THREE.Mesh | null = null
  private videoTexture: THREE.VideoTexture | null = null
  private running = false
  private starting = false
  private paused = false
  private found = false
  private startedAt = 0
  private firstFoundAt: number | null = null
  private lastTracking: TrackingResult | null = null
  private frameTimes: number[] = []
  private lastFrameAt = 0
  private trackerUpdates: number[] = []
  private aspect = 1
  private smoothing: SmoothingSettings

  constructor(options: ARSessionOptions) {
    this.options = options
    this.callbacks = options.callbacks || {}
    this.smoothing = {
      ...(options.smoothing || {
        positionCutoff: 1.6,
        positionBeta: 0.05,
        rotationSmoothing: 0.55,
        scaleSmoothing: 0.7,
      }),
    }
  }

  async start(): Promise<void> {
    if (this.running || this.starting) return
    this.starting = true
    const {engine, target, callbacks} = this.options

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error(
          window.isSecureContext
            ? 'Браузер не поддерживает доступ к камере.'
            : 'Камера доступна только по HTTPS. Откройте страницу по защищённому адресу.'
        )
      }
      if (!engine.scriptUrl) throw new Error('Не задан URL локального runtime MindAR')
      if (!target.url) throw new Error('Не задан URL цели .mind')

      // Verify the compiled target before touching the camera.
      const targetCheck = await fetch(target.url, {credentials: 'same-origin'})
      if (!targetCheck.ok) {
        throw new Error(
          targetCheck.status === 404
            ? 'Цель .mind не найдена. Соберите цель MindAR в админ-панели.'
            : `Не удалось загрузить цель .mind (HTTP ${targetCheck.status})`
        )
      }
      await targetCheck.arrayBuffer()

      callbacks?.onCameraStatus?.('requesting')
      ;(window as any).THREE = THREE
      // MindARThree constructs a CSS3DRenderer for optional CSS anchors. The
      // bundle falls back to an empty stub when this global is missing, which
      // breaks the renderer constructor, so provide the real Three.js class.
      ;(window as any).CSS3DRenderer_js = {CSS3DRenderer, CSS3DObject}
      await loadScript(engine.scriptUrl)
      const MindARThree = (window as any).MINDAR?.IMAGE?.MindARThree
      if (!MindARThree) throw new Error('Runtime MindAR загружен, но MindARThree недоступен')

      const container = document.createElement('div')
      container.className = 'vp-ar-container'
      document.body.appendChild(container)
      this.container = container

      const width = Number(target.width) || 0
      const height = Number(target.height) || 0
      this.aspect = width > 0 && height > 0 ? height / width : 1

      const params = mindarFilterParams(this.smoothing)
      const mindar = new MindARThree({
        container,
        imageTargetSrc: target.url,
        maxTrack: 1,
        uiLoading: 'no',
        uiScanning: 'no',
        uiError: 'no',
        filterMinCF: params.filterMinCF,
        filterBeta: params.filterBeta,
        warmupTolerance: 3,
        missTolerance: 3,
      })
      this.mindar = mindar

      const anchor = mindar.addAnchor(0)
      this.anchor = anchor

      if (this.options.video) {
        this.videoTexture = new THREE.VideoTexture(this.options.video)
        this.videoTexture.colorSpace = THREE.SRGBColorSpace
        this.videoTexture.minFilter = THREE.LinearFilter
        this.videoTexture.magFilter = THREE.LinearFilter
        this.videoTexture.generateMipmaps = false
        const material = new THREE.MeshBasicMaterial({
          map: this.videoTexture,
          toneMapped: false,
          side: THREE.DoubleSide,
        })
        this.videoMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, this.aspect), material)
        anchor.group.add(this.videoMesh)
      }

      anchor.onTargetFound = () => this.handleFound()
      anchor.onTargetLost = () => this.handleLost()
      anchor.onTargetUpdate = () => this.handleUpdate()

      this.startedAt = performance.now()
      this.firstFoundAt = null
      this.found = false
      this.frameTimes = []
      this.trackerUpdates = []
      this.lastFrameAt = 0

      try {
        await mindar.start()
      } catch (error) {
        throw new Error(
          window.isSecureContext
            ? `MindAR не смог запустить камеру или цель: ${error instanceof Error ? error.message : 'ошибка запуска'}`
            : 'Камера доступна только по HTTPS. Откройте страницу по защищённому адресу.'
        )
      }
      this.running = true
      this.paused = false
      callbacks?.onCameraStatus?.('hasVideo')

      const loop = () => {
        if (!this.running || this.paused) return
        const now = performance.now()
        if (this.lastFrameAt) {
          this.frameTimes.push(now - this.lastFrameAt)
          if (this.frameTimes.length > 120) this.frameTimes.shift()
        }
        this.lastFrameAt = now
        try {
          this.mindar.renderer.render(this.mindar.scene, this.mindar.camera)
        } catch (error) {
          callbacks?.onError?.(`Ошибка рендера MindAR: ${error instanceof Error ? error.message : String(error)}`)
        }
        if (this.found) this.emitCorners()
        this.reportFrame(now)
      }
      mindar.renderer.setAnimationLoop(loop)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      callbacks?.onCameraStatus?.('failed')
      callbacks?.onError?.(message)
      this.stop()
      throw error instanceof Error ? error : new Error(message)
    } finally {
      this.starting = false
    }
  }

  private buildTracking(): TrackingResult {
    const target = this.options.target
    const matrix = new THREE.Matrix4()
    if (this.anchor?.group?.matrix) matrix.fromArray(this.anchor.group.matrix.elements)
    const position = new THREE.Vector3()
    const quaternion = new THREE.Quaternion()
    const scale = new THREE.Vector3()
    matrix.decompose(position, quaternion, scale)
    return {
      name: target.name,
      pose: {
        position: {x: position.x, y: position.y, z: position.z},
        rotation: {x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w},
        scale: scale.x,
      },
      homography: null,
      width: Number(target.width) || 1,
      height: Number(target.height) || 1,
    }
  }

  private emitCorners() {
    const mindar = this.mindar
    const anchor = this.anchor
    const container = this.container
    if (!mindar || !anchor || !container) return
    const width = container.clientWidth || window.innerWidth
    const height = container.clientHeight || window.innerHeight
    const halfH = this.aspect / 2
    const local: [number, number][] = [
      [-0.5, -halfH],
      [0.5, -halfH],
      [0.5, halfH],
      [-0.5, halfH],
    ]
    const corners: ScreenPoint[] = local.map(([x, y]) => {
      const vector = new THREE.Vector3(x, y, 0).applyMatrix4(anchor.group.matrix).project(mindar.camera)
      return {
        x: (vector.x * 0.5 + 0.5) * width,
        y: (-vector.y * 0.5 + 0.5) * height,
      }
    })
    this.callbacks.onCorners?.(corners)
  }

  private reportFrame(now: number) {
    const sorted = [...this.frameTimes].sort((a, b) => a - b)
    const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0
    const average = this.frameTimes.length
      ? this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length
      : 0
    while (this.trackerUpdates.length && now - this.trackerUpdates[0] > 2000) this.trackerUpdates.shift()
    let trackerFps: number | null = null
    if (this.trackerUpdates.length >= 2) {
      const span = (this.trackerUpdates[this.trackerUpdates.length - 1] - this.trackerUpdates[0]) / 1000
      if (span > 0.2) trackerFps = Number(((this.trackerUpdates.length - 1) / span).toFixed(1))
    }
    const video = this.mindar?.video as HTMLVideoElement | undefined
    const stats: FrameStats = {
      frameTime: average,
      latencyMs: null,
      fps: median > 0 ? Math.min(120, 1000 / median) : 0,
      trackerFps,
      cameraWidth: video?.videoWidth || null,
      cameraHeight: video?.videoHeight || null,
    }
    this.callbacks.onFrame?.(stats)
  }

  private handleFound() {
    if (this.found) return
    this.found = true
    if (this.firstFoundAt === null) this.firstFoundAt = performance.now()
    const result = this.buildTracking()
    this.lastTracking = result
    this.callbacks.onTargetFound?.(result)
  }

  private handleUpdate() {
    // MindARThree calls onTargetUpdate even right after onTargetLost, when the
    // anchor is not visible and worldMatrix was null (stale/zero group.matrix).
    // Never report such an update as a detection or a reacquisition.
    if (!this.anchor?.visible) {
      this.handleLost()
      return
    }
    const now = performance.now()
    this.trackerUpdates.push(now)
    const result = this.buildTracking()
    this.lastTracking = result
    if (!this.found) this.handleFound()
    this.callbacks.onTargetUpdated?.(result)
  }

  private handleLost() {
    if (!this.found) return
    this.found = false
    this.lastTracking = null
    this.callbacks.onCorners?.(null)
    this.callbacks.onTargetLost?.()
  }

  setSmoothing(settings: Partial<SmoothingSettings>) {
    this.smoothing = {...this.smoothing, ...settings}
    const params = mindarFilterParams(this.smoothing)
    const controller = this.mindar?.controller
    if (!controller) return
    controller.filterMinCF = params.filterMinCF
    controller.filterBeta = params.filterBeta
    for (const state of controller.trackingStates || []) {
      if (state?.filter) {
        state.filter.minCutOff = params.filterMinCF
        state.filter.beta = params.filterBeta
      }
    }
  }

  tracking(): TrackingResult | null {
    return this.lastTracking
  }

  pause() {
    if (!this.running || this.paused) return
    this.paused = true
    try {
      this.mindar?.renderer?.setAnimationLoop(null)
      this.mindar?.video?.pause?.()
      this.mindar?.controller?.stopProcessVideo?.()
    } catch {
      // Ignore pause errors.
    }
  }

  resume() {
    if (!this.running || !this.paused) return
    this.paused = false
    const video = this.mindar?.video
    if (video) {
      video.play?.().catch(() => {})
      this.mindar?.controller?.processVideo?.(video)
    }
    const loop = () => {
      if (!this.running || this.paused) return
      const now = performance.now()
      if (this.lastFrameAt) {
        this.frameTimes.push(now - this.lastFrameAt)
        if (this.frameTimes.length > 120) this.frameTimes.shift()
      }
      this.lastFrameAt = now
      this.mindar?.renderer?.render(this.mindar.scene, this.mindar.camera)
      if (this.found) this.emitCorners()
      this.reportFrame(now)
    }
    this.mindar?.renderer?.setAnimationLoop(loop)
  }

  stop() {
    this.running = false
    this.starting = false
    this.paused = false
    this.found = false
    this.lastTracking = null
    const mindar = this.mindar
    try {
      mindar?.renderer?.setAnimationLoop?.(null)
    } catch {
      // Ignore.
    }
    try {
      const video = mindar?.video as HTMLVideoElement | null
      video?.pause?.()
      const stream = video?.srcObject as MediaStream | null
      stream?.getTracks?.().forEach((track) => track.stop())
      video?.remove?.()
    } catch {
      // Camera may already be stopped.
    }
    try {
      mindar?.controller?.stopProcessVideo?.()
      mindar?.controller?.dispose?.()
    } catch {
      // Ignore.
    }
    try {
      mindar?.renderer?.dispose?.()
      mindar?.renderer?.forceContextLoss?.()
    } catch {
      // Ignore.
    }
    if (mindar) {
      // MindARThree binds resize without keeping a reference; neutralize it.
      mindar.resize = () => {}
    }
    this.videoTexture?.dispose()
    this.videoTexture = null
    if (this.videoMesh) {
      this.videoMesh.geometry.dispose()
      ;(this.videoMesh.material as THREE.Material).dispose()
      this.videoMesh = null
    }
    this.anchor = null
    this.mindar = null
    if (this.container) {
      this.container.innerHTML = ''
      this.container.remove()
      this.container = null
    }
  }
}
