// Smoothing of engine poses. The engine has no smoothing settings in its public
// API, so smoothing is applied here, before the pose reaches the 3D layer.
import type {Quat, SmoothingSettings, TargetPose, Vec3} from './types'
import {DEFAULT_SMOOTHING} from './types'

class LowPass {
  private value: number | null = null
  private previous: number | null = null

  constructor(private readonly alpha: number) {}

  filter(next: number, cutoff: number, dt: number): number {
    // Exponential smoothing with a cutoff frequency.
    const alpha = this.alphaFromCutoff(cutoff, dt)
    this.value = this.value === null ? next : this.value + alpha * (next - this.value)
    return this.value
  }

  private alphaFromCutoff(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * Math.max(0.0001, cutoff))
    return 1 / (1 + tau / Math.max(0.0001, dt))
  }

  reset() {
    this.value = null
    this.previous = null
  }
}

function slerp(a: Quat, b: Quat, t: number): Quat {
  let cos = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w
  let bx = b.x
  let by = b.y
  let bz = b.z
  let bw = b.w
  if (cos < 0) {
    cos = -cos
    bx = -bx
    by = -by
    bz = -bz
    bw = -bw
  }
  if (cos > 0.9995) {
    const x = a.x + t * (bx - a.x)
    const y = a.y + t * (by - a.y)
    const z = a.z + t * (bz - a.z)
    const w = a.w + t * (bw - a.w)
    const norm = Math.hypot(x, y, z, w) || 1
    return {x: x / norm, y: y / norm, z: z / norm, w: w / norm}
  }
  const theta = Math.acos(cos)
  const sinTheta = Math.sin(theta)
  const w1 = Math.sin((1 - t) * theta) / sinTheta
  const w2 = Math.sin(t * theta) / sinTheta
  return {
    x: a.x * w1 + bx * w2,
    y: a.y * w1 + by * w2,
    z: a.z * w1 + bz * w2,
    w: a.w * w1 + bw * w2,
  }
}

export class TrackingController {
  private settings: SmoothingSettings
  private filters = {
    x: new LowPass(0.5),
    y: new LowPass(0.5),
    z: new LowPass(0.5),
  }
  private lastTime = 0
  private smoothed: TargetPose | null = null

  constructor(settings: Partial<SmoothingSettings> = {}) {
    this.settings = {...DEFAULT_SMOOTHING, ...settings}
  }

  setSettings(settings: Partial<SmoothingSettings>) {
    this.settings = {...this.settings, ...settings}
  }

  getSettings(): SmoothingSettings {
    return {...this.settings}
  }

  reset() {
    this.filters.x.reset()
    this.filters.y.reset()
    this.filters.z.reset()
    this.smoothed = null
    this.lastTime = 0
  }

  /** Feed a raw engine pose, get a smoothed pose for rendering. */
  update(pose: TargetPose, timeMs: number): TargetPose {
    const dt = this.lastTime ? Math.min(0.2, (timeMs - this.lastTime) / 1000) : 1 / 60
    this.lastTime = timeMs

    const previous = this.smoothed
    // Speed boost: large jumps pass through faster (One Euro idea, simplified).
    const speed = previous
      ? Math.hypot(
        pose.position.x - previous.position.x,
        pose.position.y - previous.position.y,
        pose.position.z - previous.position.z
      ) / Math.max(pose.scale, 0.0001)
      : 0
    const cutoff = this.settings.positionCutoff * (1 + speed * this.settings.positionBeta * 100)
    const position: Vec3 = {
      x: this.filters.x.filter(pose.position.x, cutoff, dt),
      y: this.filters.y.filter(pose.position.y, cutoff, dt),
      z: this.filters.z.filter(pose.position.z, cutoff, dt),
    }

    const rotation = previous
      ? slerp(
        previous.rotation,
        pose.rotation,
        1 - Math.min(0.95, Math.max(0, this.settings.rotationSmoothing))
      )
      : {...pose.rotation}

    const scale = previous
      ? previous.scale +
        (pose.scale - previous.scale) * (1 - Math.min(0.98, Math.max(0, this.settings.scaleSmoothing)))
      : pose.scale

    this.smoothed = {...pose, position, rotation, scale}
    return this.smoothed
  }

  current(): TargetPose | null {
    return this.smoothed
  }
}
