import {execFile, spawn} from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import {promisify} from 'node:util'
import {config} from '../../config.js'

const exec = promisify(execFile)

const WARNING_NO_FFMPEG =
  'FFmpeg не найден: видео сохранено без оптимизации. Для мобильных браузеров нужно H.264/AAC с faststart.'

export async function ffmpegAvailable() {
  try {
    await exec(config.ffmpegPath, ['-version'], {timeout: 5000})
    return true
  } catch {
    return false
  }
}

export async function probeVideo(file) {
  let fallback = null
  try {
    const {stdout} = await exec(
      config.ffprobePath,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
      {timeout: 20000}
    )
    const info = JSON.parse(stdout)
    const video = (info.streams || []).find((s) => s.codec_type === 'video')
    const audio = (info.streams || []).find((s) => s.codec_type === 'audio')
    return {
      duration: Number(info.format?.duration) || null,
      width: video?.width ?? null,
      height: video?.height ?? null,
      videoCodec: video?.codec_name ?? null,
      videoPixFmt: video?.pix_fmt ?? null,
      audioCodec: audio?.codec_name ?? null,
      hasAudio: Boolean(audio),
      formatName: info.format?.format_name ?? null,
      faststart: video ? await hasFaststart(file) : false,
      available: true,
    }
  } catch (error) {
    fallback = await readMp4Header(file)
    if (fallback && !fallback.available) {
      fallback.faststart = await hasFaststart(file)
    }
    return fallback
  }
}

// True when the moov atom (the index) comes before mdat (the media data).
export async function hasFaststart(file) {
  let handle
  try {
    handle = await fs.open(file, 'r')
    const stat = await handle.stat()
    const header = Buffer.alloc(16)
    let offset = 0
    let seenMdat = false
    for (let i = 0; i < 1000 && offset + 8 <= stat.size; i++) {
      const {bytesRead} = await handle.read(header, 0, 16, offset)
      if (bytesRead < 8) break
      let size = header.readUInt32BE(0)
      const type = header.subarray(4, 8).toString('latin1')
      let headerSize = 8
      if (size === 1) {
        if (bytesRead < 16) break
        size = Number(header.readBigUInt64BE(8))
        headerSize = 16
      } else if (size === 0) {
        size = stat.size - offset
      }
      if (size < headerSize) break
      if (type === 'moov') return !seenMdat
      if (type === 'mdat') seenMdat = true
      offset += size
    }
    return false
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

// Fallback when ffprobe is missing: read the MP4 boxes for duration and size.
async function readMp4Header(file) {
  try {
    const handle = await fs.open(file, 'r')
    const stat = await handle.stat()
    const buffer = Buffer.alloc(Math.min(stat.size, 4 * 1024 * 1024))
    await handle.read(buffer, 0, buffer.length, 0)
    await handle.close()

    let duration = null
    const mvhd = buffer.indexOf('mvhd')
    if (mvhd > 0) {
      const version = buffer[mvhd + 4]
      if (version === 0) {
        const timescale = buffer.readUInt32BE(mvhd + 16)
        const durationUnits = buffer.readUInt32BE(mvhd + 20)
        duration = timescale ? durationUnits / timescale : null
      } else {
        const timescale = buffer.readUInt32BE(mvhd + 24)
        const durationUnits = Number(buffer.readBigUInt64BE(mvhd + 28))
        duration = timescale ? durationUnits / timescale : null
      }
    }

    let width = null
    let height = null
    const tkhd = buffer.indexOf('tkhd')
    if (tkhd > 0) {
      const version = buffer[tkhd + 4]
      const offset = tkhd + (version === 1 ? 92 : 80)
      if (offset + 8 <= buffer.length) {
        width = Math.round(buffer.readUInt32BE(offset) / 65536)
        height = Math.round(buffer.readUInt32BE(offset + 4) / 65536)
      }
    }
    return {
      duration,
      width,
      height,
      videoCodec: null,
      videoPixFmt: null,
      audioCodec: null,
      hasAudio: null,
      formatName: null,
      faststart: false,
      available: false,
    }
  } catch {
    return {
      duration: null,
      width: null,
      height: null,
      videoCodec: null,
      videoPixFmt: null,
      audioCodec: null,
      hasAudio: null,
      formatName: null,
      faststart: false,
      available: false,
    }
  }
}

/**
 * Decides what to do with a source video.
 * - 'none': already H.264 (8-bit 4:2:0) + AAC (or no audio) with faststart.
 * - 'remux': video and audio are compatible, but the index is not at the front.
 * - 'transcode': codec, pixel format, audio or unknown metadata needs a full pass.
 */
export function planVideo(probe) {
  if (!probe?.available) return 'transcode'
  const videoOk = probe.videoCodec === 'h264' && probe.videoPixFmt === 'yuv420p'
  const audioOk = !probe.hasAudio || probe.audioCodec === 'aac'
  if (!videoOk || !audioOk) return 'transcode'
  if (!probe.faststart) return 'remux'
  return 'none'
}

const transcodeArgs = (input, output) => [
  '-y',
  '-i', input,
  '-map', '0:v:0',
  '-map', '0:a:0?',
  '-sn',
  '-dn',
  '-c:v', 'libx264',
  '-profile:v', 'main',
  '-level', '4.1',
  '-preset', 'veryfast',
  '-crf', '23',
  '-pix_fmt', 'yuv420p',
  '-c:a', 'aac',
  '-b:a', '128k',
  '-movflags', '+faststart',
  '-max_muxing_queue_size', '1024',
  output,
]

const remuxArgs = (input, output) => [
  '-y',
  '-i', input,
  '-map', '0:v:0',
  '-map', '0:a:0?',
  '-sn',
  '-dn',
  '-c', 'copy',
  '-movflags', '+faststart',
  output,
]

function runFfmpeg(args) {
  return new Promise((resolve) => {
    const child = spawn(config.ffmpegPath, args, {stdio: ['ignore', 'ignore', 'pipe']})
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
      if (stderr.length > 20000) stderr = stderr.slice(-20000)
    })
    child.on('exit', (code) => {
      const tail = stderr.split('\n').map((line) => line.trim()).filter(Boolean).slice(-2).join(' ')
      resolve({ok: code === 0, stderr: tail})
    })
    child.on('error', (error) => resolve({ok: false, stderr: String(error?.message || error)}))
  })
}

/**
 * Prepares the video for mobile browsers: H.264 Main + AAC in MP4 with the index
 * at the front. Already compatible files are kept; compatible files without
 * faststart are remuxed without re-encoding; other files are transcoded.
 * Skips work and returns a warning when ffmpeg is missing.
 * @param {{input: string, output: string, probe: object, onProgress?: (p:number, stage: string)=>void}} options
 */
export async function optimizeVideo({input, output, probe, onProgress}) {
  const passthrough = (warning) => ({
    transcoded: false,
    mode: 'none',
    videoPath: input,
    width: probe.width,
    height: probe.height,
    duration: probe.duration,
    warning: warning || null,
  })

  const mode = planVideo(probe)
  if (mode === 'none') {
    return {...passthrough(null)}
  }

  if (!(await ffmpegAvailable())) {
    return passthrough(WARNING_NO_FFMPEG)
  }
  let step = mode
  let result
  if (step === 'remux') {
    onProgress?.(82, 'Подготовка видео (faststart)')
    result = await runFfmpeg(remuxArgs(input, output))
    if (!result.ok) {
      // Remux can fail on unusual containers; fall back to a full transcode.
      await fs.rm(output, {force: true}).catch(() => {})
      step = 'transcode'
    }
  }

  if (step === 'transcode') {
    onProgress?.(82, 'Обработка видео (H.264/AAC)')
    result = await runFfmpeg(transcodeArgs(input, output))
  }

  if (!result?.ok) {
    await fs.rm(output, {force: true}).catch(() => {})
    const details = result?.stderr ? ` (${result.stderr.slice(-300)})` : ''
    return passthrough(`Не удалось оптимизировать видео: файл сохранён как загружен.${details}`)
  }

  const next = await probeVideo(output)
  return {
    transcoded: true,
    mode: step,
    videoPath: output,
    width: next.width ?? probe.width,
    height: next.height ?? probe.height,
    duration: next.duration ?? probe.duration,
    warning: null,
  }
}

export const videoFileName = (optimized) => (optimized ? 'video-h264.mp4' : 'video.mp4')

export function filePath(dir, name) {
  return path.join(dir, name)
}
