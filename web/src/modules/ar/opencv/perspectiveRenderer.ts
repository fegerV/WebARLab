// Minimal WebGL renderer that draws a video texture onto an arbitrary
// quadrilateral with perspective-correct interpolation.
import {computeHomography} from '../../../../../server/src/modules/vision/features.js'

export interface ScreenCorner {
  x: number
  y: number
}

const VERTEX_SOURCE = `
attribute vec2 aPos;
attribute vec3 aUvq;
varying vec3 vUvq;
uniform vec2 uRes;
void main() {
  vec2 clip = aPos / uRes * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  vUvq = aUvq;
}
`

const FRAGMENT_SOURCE = `
precision mediump float;
varying vec3 vUvq;
uniform sampler2D uTex;
void main() {
  vec2 uv = vUvq.xy / vUvq.z;
  gl_FragColor = texture2D(uTex, uv);
}
`

function compile(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('Не удалось создать shader')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader)
    gl.deleteShader(shader)
    throw new Error(`Ошибка компиляции shader: ${log}`)
  }
  return shader
}

export class PerspectiveVideoRenderer {
  private gl: WebGLRenderingContext | null
  private program: WebGLProgram | null = null
  private buffer: WebGLBuffer | null = null
  private texture: WebGLTexture | null = null
  private aPos = -1
  private aUvq = -1
  private uRes: WebGLUniformLocation | null = null
  private uTex: WebGLUniformLocation | null = null
  private vertices = new Float32Array(6 * 5)
  private disposed = false

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: true,
      preserveDrawingBuffer: false,
    })
    this.gl = gl
    if (!gl) return
    const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SOURCE)
    const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SOURCE)
    const program = gl.createProgram()
    if (!program) throw new Error('Не удалось создать WebGL program')
    gl.attachShader(program, vertex)
    gl.attachShader(program, fragment)
    gl.linkProgram(program)
    gl.deleteShader(vertex)
    gl.deleteShader(fragment)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program)
      gl.deleteProgram(program)
      throw new Error(`Не удалось собрать WebGL program: ${log}`)
    }
    this.program = program
    this.aPos = gl.getAttribLocation(program, 'aPos')
    this.aUvq = gl.getAttribLocation(program, 'aUvq')
    this.uRes = gl.getUniformLocation(program, 'uRes')
    this.uTex = gl.getUniformLocation(program, 'uTex')
    this.buffer = gl.createBuffer()
    this.texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.BLEND)
  }

  get available(): boolean {
    return Boolean(this.gl && this.program)
  }

  resize(width: number, height: number) {
    if (!this.gl) return
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    }
    this.gl.viewport(0, 0, width, height)
  }

  clear() {
    const gl = this.gl
    if (!gl || this.disposed) return
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
  }

  draw(video: HTMLVideoElement | null, corners: ScreenCorner[] | null, canvasWidth: number, canvasHeight: number) {
    const gl = this.gl
    if (!gl || !this.program || this.disposed) return
    this.clear()
    if (!corners || corners.length !== 4 || !video || video.readyState < 2 || !video.videoWidth) return

    const uv = [
      {x: 0, y: 0},
      {x: 1, y: 0},
      {x: 1, y: 1},
      {x: 0, y: 1},
    ]
    const H = computeHomography(uv, corners)
    if (!H) return

    const q = (u: number, v: number) => H[6] * u + H[7] * v + H[8]
    const vertices = this.vertices
    const order = [0, 1, 2, 0, 2, 3]
    for (let i = 0; i < 6; i++) {
      const index = order[i]
      const corner = corners[index]
      const u = uv[index].x
      const v = uv[index].y
      const w = q(u, v)
      const o = i * 5
      vertices[o] = corner.x
      vertices[o + 1] = corner.y
      vertices[o + 2] = u * w
      vertices[o + 3] = v * w
      vertices[o + 4] = w
    }

    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video)
    } catch {
      return
    }

    gl.useProgram(this.program)
    gl.uniform2f(this.uRes, canvasWidth, canvasHeight)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    gl.uniform1i(this.uTex, 0)

    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW)
    const stride = 5 * 4
    gl.enableVertexAttribArray(this.aPos)
    gl.vertexAttribPointer(this.aPos, 2, gl.FLOAT, false, stride, 0)
    gl.enableVertexAttribArray(this.aUvq)
    gl.vertexAttribPointer(this.aUvq, 3, gl.FLOAT, false, stride, 2 * 4)
    gl.drawArrays(gl.TRIANGLES, 0, 6)
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    const gl = this.gl
    if (!gl) return
    try {
      if (this.texture) gl.deleteTexture(this.texture)
      if (this.buffer) gl.deleteBuffer(this.buffer)
      if (this.program) gl.deleteProgram(this.program)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    } catch {
      // Ignore cleanup errors.
    }
    this.gl = null
    this.program = null
    this.buffer = null
    this.texture = null
  }
}
