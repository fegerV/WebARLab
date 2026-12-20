// Video Player module.
// One video element feeds the 3D texture. A second element is used only for the
// experimental center mode, so the playhead is never reset when the portrait is
// lost and found again.
export interface VideoPlayerOptions {
  url: string
  muted: boolean
  loop?: boolean
}

export class VideoPlayer {
  readonly video: HTMLVideoElement
  private overlay: HTMLVideoElement | null = null
  private overlayHost: HTMLElement | null = null
  private muted: boolean
  private centerMode = false

  constructor(options: VideoPlayerOptions) {
    this.video = document.createElement('video')
    this.video.src = options.url
    this.video.loop = options.loop ?? true
    this.video.muted = options.muted
    this.video.playsInline = true
    this.video.setAttribute('playsinline', '')
    this.video.preload = 'auto'
    this.video.crossOrigin = 'anonymous'
    this.video.style.display = 'none'
    document.body.appendChild(this.video)
    this.muted = options.muted
  }

  get element(): HTMLVideoElement {
    return this.video
  }

  get isMuted(): boolean {
    return this.muted
  }

  get isCenterMode(): boolean {
    return this.centerMode
  }

  async play(): Promise<void> {
    try {
      await this.video.play()
    } catch {
      // Autoplay can be blocked; the play() call from a user gesture works.
    }
  }

  pause() {
    this.video.pause()
    this.overlay?.pause()
  }

  setMuted(muted: boolean) {
    this.muted = muted
    this.video.muted = muted
    if (this.overlay) this.overlay.muted = muted
  }

  /** Mounts an overlay element that can show the video in the middle of the screen. */
  setOverlayHost(host: HTMLElement | null) {
    this.overlayHost = host
    if (!host) {
      this.overlay?.remove()
      this.overlay = null
      return
    }
    if (!this.overlay) {
      this.overlay = document.createElement('video')
      this.overlay.playsInline = true
      this.overlay.setAttribute('playsinline', '')
      this.overlay.loop = this.video.loop
      this.overlay.muted = this.muted
      this.overlay.className = 'vp-center-video'
      this.overlay.src = this.video.src
    }
    if (this.overlay.parentElement !== host) host.appendChild(this.overlay)
  }

  setCenterMode(enabled: boolean) {
    this.centerMode = enabled
    if (!enabled) this.hideCenter()
  }

  showCenter() {
    if (!this.overlay) return
    this.overlay.currentTime = this.video.currentTime
    this.overlay.muted = this.muted
    void this.overlay.play().catch(() => {})
    this.overlay.classList.add('visible')
  }

  hideCenter() {
    if (!this.overlay) return
    this.overlay.classList.remove('visible')
    // Keep the overlay playhead in sync with the texture source.
    if (Math.abs(this.overlay.currentTime - this.video.currentTime) > 0.1) {
      this.overlay.currentTime = this.video.currentTime
    }
    this.overlay.pause()
  }

  dispose() {
    this.video.pause()
    this.video.remove()
    this.overlay?.remove()
    this.overlay = null
  }
}
